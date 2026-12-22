"use strict";

var utils = require("./utils");
var cheerio = require("cheerio");
var log = require("npmlog");
var { checkForFCAUpdate } = require("./checkUpdate");
const fs = require('fs');
const path = require('path');
const request = require('request');
log.maxRecordSize = 100;
var checkVerified = null;
// Set by buildAPI() when the loaded page is not a usable session, so
// loginHelper can surface the real reason instead of a generic error.
var lastBuildApiError = null;

var langData = null;
try { langData = require('./Language/index.json'); } catch (_) { langData = null; }
function getLang(key, ...args) {
    try {
        var cfgLang = 'en';
        try { cfgLang = require('./config.json').language || 'en'; } catch (_) { }
        var block = (langData || []).find(l => l.Language === cfgLang) || (langData || []).find(l => l.Language === 'en');
        var text = block && block.Folder && block.Folder.Index && block.Folder.Index[key];
        if (!text) return key;
        args.forEach((a, i) => { text = text.split(`%${i + 1}`).join(a); });
        return text;
    } catch (_) {
        return key;
    }
}
function getWish() {
    var hour = new Date().getHours();
    if (hour >= 5 && hour < 12) return getLang("WishMorning");
    if (hour >= 12 && hour < 17) return getLang("WishAfternoon");
    if (hour >= 17 && hour < 20) return getLang("WishEvening");
    return getLang("WishNight");
}
const Boolean_Option = ['online', 'selfListen', 'listenEvents', 'updatePresence', 'forceLogin', 'autoMarkDelivery', 'autoMarkRead', 'listenTyping', 'autoReconnect', 'emitReady', 'antiBan'];


function setOptions(globalOptions, options) {
    Object.keys(options).map(function (key) {
        switch (Boolean_Option.includes(key)) {
            case true: {
                globalOptions[key] = Boolean(options[key]);
                break;
            }
            case false: {
                switch (key) {
                    case 'pauseLog': {
                        if (options.pauseLog) log.pause();
                        else log.resume();
                        break;
                    }
                    case 'logLevel': {
                        log.level = options.logLevel;
                        globalOptions.logLevel = options.logLevel;
                        break;
                    }
                    case 'logRecordSize': {
                        log.maxRecordSize = options.logRecordSize;
                        globalOptions.logRecordSize = options.logRecordSize;
                        break;
                    }
                    case 'pageID': {
                        globalOptions.pageID = options.pageID.toString();
                        break;
                    }
                    case 'userAgent': {
                        globalOptions.userAgent = (options.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36');
                        break;
                    }
                    case 'proxy': {
                        if (typeof options.proxy != "string") {
                            delete globalOptions.proxy;
                            utils.setProxy();
                        } else {
                            globalOptions.proxy = options.proxy;
                            utils.setProxy(globalOptions.proxy);
                        }
                        break;
                    }
                    case 'appStateFile': {
                        if (typeof options.appStateFile === "string") {
                            globalOptions.appStateFile = options.appStateFile;
                        }
                        break;
                    }
                    default: {
                        log.warn("setOptions", "Unrecognized option given to setOptions: " + key);
                        break;
                    }
                }
                break;
            }
        }
    });
}

function buildAPI(globalOptions, html, jar) {
    let fb_dtsg = null;
    let irisSeqID = null;
    function extractFromHTML() {
        try {
            const $ = cheerio.load(html);
            $('script').each((i, script) => {
                if (!fb_dtsg) {
                    const scriptText = $(script).html() || '';
                    const patterns = [
                        /\["DTSGInitialData",\[\],{"token":"([^"]+)"}]/,
                        /\["DTSGInitData",\[\],{"token":"([^"]+)"/,
                        /"token":"([^"]+)"/,
                        /{\\"token\\":\\"([^\\]+)\\"/,
                        /,\{"token":"([^"]+)"\},\d+\]/,
                        /"async_get_token":"([^"]+)"/,
                        /"dtsg":\{"token":"([^"]+)"/,
                        /DTSGInitialData[^>]+>([^<]+)/
                    ];
                    for (const pattern of patterns) {
                        const match = scriptText.match(pattern);
                        if (match && match[1]) {
                            try {
                                const possibleJson = match[1].replace(/\\"/g, '"');
                                const parsed = JSON.parse(possibleJson);
                                fb_dtsg = parsed.token || parsed;
                            } catch {
                                fb_dtsg = match[1];
                            }
                            if (fb_dtsg) break;
                        }
                    }
                }
            });
            if (!fb_dtsg) {
                const dtsgInput = $('input[name="fb_dtsg"]').val();
                if (dtsgInput) fb_dtsg = dtsgInput;
            }
            const seqMatches = html.match(/irisSeqID":"([^"]+)"/);
            if (seqMatches && seqMatches[1]) {
                irisSeqID = seqMatches[1];
            }
            try {
                const jsonMatches = html.match(/\{"dtsg":({[^}]+})/);
                if (jsonMatches && jsonMatches[1]) {
                    const dtsgData = JSON.parse(jsonMatches[1]);
                    if (dtsgData.token) fb_dtsg = dtsgData.token;
                }
            } catch { }
            if (fb_dtsg) {
                console.log(getLang("FoundDtsg"));
            }
        } catch (e) {
            console.log(getLang("ErrorFindDtsg", e));
        }
    }
    extractFromHTML();
    lastBuildApiError = null;
    var userID;
    var cookies = jar.getCookies("https://www.facebook.com");
    var userCookie = cookies.find(cookie => cookie.cookieString().startsWith("c_user="));
    var tiktikCookie = cookies.find(cookie => cookie.cookieString().startsWith("i_user="));
    // Detect a checkpoint / restriction page before the cookie check: a
    // restricted account lands on the checkpoint form instead of the
    // homepage. Reporting that as "invalid cookie" hid the real cause and made
    // the bot re-login against a restricted account.
    if (html.includes("/checkpoint/block/?next") ||
        html.includes('id="checkpointSubmitButton"') ||
        html.includes('name="checkpoint_data"')) {
        lastBuildApiError = new Error(getLang("LoginErrorCheckpoint"));
        lastBuildApiError.error = "checkpoint";
        lastBuildApiError.checkpoint = true;
        console.log(getLang("LoginErrorCheckpoint"));
        return log.error('error', getLang("LoginErrorCheckpoint"), 'error');
    }
    if (!userCookie && !tiktikCookie) {
        lastBuildApiError = new Error(getLang("LoginErrorCookie"));
        lastBuildApiError.error = "not_logged_in";
        console.log(getLang("LoginErrorCookie"));
        return log.error(getLang("LoginErrorCookie"));
    }
    userID = (tiktikCookie || userCookie).cookieString().split("=")[1];
    try { clearInterval(checkVerified); } catch (_) { }
    const clientID = (Math.random() * 2147483648 | 0).toString(16);
    let mqttEndpoint = `wss://edge-chat.facebook.com/chat?region=pnb`;
    let region = "PNB";

    try {
        const endpointMatch = html.match(/"endpoint":"([^"]+)"/);
        if (endpointMatch) {
            let ep = endpointMatch[1].replace(/\\\//g, '/');
            try {
                const epUrl = new URL(ep);
                epUrl.searchParams.delete('sid');
                epUrl.searchParams.delete('cid');
                region = epUrl.searchParams.get('region')?.toUpperCase() || "PNB";
                mqttEndpoint = epUrl.toString();
            } catch (_) {
                mqttEndpoint = ep.replace(/[?&]sid=[^&]*/g, '').replace(/[?&]cid=[^&]*/g, '');
                region = (mqttEndpoint.match(/region=([^&]+)/) || [])[1]?.toUpperCase() || "PNB";
            }
        }
    } catch (e) {
        console.log(getLang("MqttEndpointDefault"));
    }
    log.info(getLang("LoggingIn"));
    var ctx = {
        userID: userID,
        jar: jar,
        clientID: clientID,
        globalOptions: globalOptions,
        loggedIn: true,
        access_token: 'NONE',
        clientMutationId: 0,
        mqttClient: undefined,
        lastSeqId: irisSeqID,
        syncToken: undefined,
        mqttEndpoint: mqttEndpoint,
        region: region,
        firstListen: true,
        fb_dtsg: fb_dtsg,
        req_ID: 0,
        callback_Task: {},
        wsReqNumber: 0,
        wsTaskNumber: 0,
        reqCallbacks: {},
        threadTypes: {}
    };
    let config = { enableTypingIndicator: true, typingDuration: 4000 };
    try {
        const rootConfigPath = path.join(process.cwd(), 'config.json');
        if (fs.existsSync(rootConfigPath)) {
            const rootConfig = JSON.parse(fs.readFileSync(rootConfigPath, 'utf8'));
            if (rootConfig && typeof rootConfig === 'object') {
                if (typeof rootConfig.enableTypingIndicator !== 'undefined') config.enableTypingIndicator = rootConfig.enableTypingIndicator;
                if (typeof rootConfig.typingDuration !== 'undefined') config.typingDuration = rootConfig.typingDuration;
                if (typeof rootConfig.antiBan !== 'undefined') globalOptions.antiBan = Boolean(rootConfig.antiBan);
            }
        }

        const fcaConfigPath = path.join(__dirname, 'config.json');
        if (fs.existsSync(fcaConfigPath)) {
            const fcaConfig = JSON.parse(fs.readFileSync(fcaConfigPath, 'utf8'));
            if (fcaConfig && typeof fcaConfig === 'object') {
                if (typeof fcaConfig.enableTypingIndicator !== 'undefined') config.enableTypingIndicator = fcaConfig.enableTypingIndicator;
                if (typeof fcaConfig.typingDuration !== 'undefined') config.typingDuration = fcaConfig.typingDuration;
            }
        }

        if (global.GoatBot && global.GoatBot.config) {
            if (typeof global.GoatBot.config.enableTypingIndicator !== 'undefined') config.enableTypingIndicator = global.GoatBot.config.enableTypingIndicator;
            if (typeof global.GoatBot.config.typingDuration !== 'undefined') config.typingDuration = global.GoatBot.config.typingDuration;
            if (typeof global.GoatBot.config.antiBan !== 'undefined') globalOptions.antiBan = Boolean(global.GoatBot.config.antiBan);
        }
    } catch (e) {
        console.log(getLang("ErrorConfigLoad", e));
    }

    const refreshFcaConfig = () => {
        try {
            const updatedConfig = { enableTypingIndicator: true, typingDuration: 4000 };

            if (fs.existsSync(path.join(process.cwd(), 'config.json'))) {
                const rootConfig = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config.json'), 'utf8'));
                if (rootConfig && typeof rootConfig === 'object') {
                    if (typeof rootConfig.enableTypingIndicator !== 'undefined') updatedConfig.enableTypingIndicator = rootConfig.enableTypingIndicator;
                    if (typeof rootConfig.typingDuration !== 'undefined') updatedConfig.typingDuration = rootConfig.typingDuration;
                    if (typeof rootConfig.antiBan !== 'undefined') globalOptions.antiBan = Boolean(rootConfig.antiBan);
                }
            }

            if (fs.existsSync(path.join(__dirname, 'config.json'))) {
                const fcaConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
                if (fcaConfig && typeof fcaConfig === 'object') {
                    if (typeof fcaConfig.enableTypingIndicator !== 'undefined') updatedConfig.enableTypingIndicator = fcaConfig.enableTypingIndicator;
                    if (typeof fcaConfig.typingDuration !== 'undefined') updatedConfig.typingDuration = fcaConfig.typingDuration;
                }
            }

            if (global.GoatBot && global.GoatBot.config) {
                if (typeof global.GoatBot.config.enableTypingIndicator !== 'undefined') updatedConfig.enableTypingIndicator = global.GoatBot.config.enableTypingIndicator;
                if (typeof global.GoatBot.config.typingDuration !== 'undefined') updatedConfig.typingDuration = global.GoatBot.config.typingDuration;
                if (typeof global.GoatBot.config.antiBan !== 'undefined') globalOptions.antiBan = Boolean(global.GoatBot.config.antiBan);
            }

            ctx.config = updatedConfig;
            config = updatedConfig;
            if (global.GoatBot) global.GoatBot.config = global.GoatBot.config || {};
            if (global.GoatBot && typeof global.GoatBot.config.enableTypingIndicator !== 'undefined') {
                global.GoatBot.config.enableTypingIndicator = updatedConfig.enableTypingIndicator;
            }
            if (global.GoatBot && typeof global.GoatBot.config.typingDuration !== 'undefined') {
                global.GoatBot.config.typingDuration = updatedConfig.typingDuration;
            }
        } catch (e) {
            console.log(getLang("ErrorConfigRefresh", e));
        }
    };

    refreshFcaConfig();

    ctx.refreshFcaConfig = refreshFcaConfig;
    if (global.GoatBot) {
        global.GoatBot.refreshFcaConfig = refreshFcaConfig;
    }

    try {
        const _e2eeRootPath = path.join(process.cwd(), 'config.json');
        if (fs.existsSync(_e2eeRootPath)) {
            const _rootCfg = JSON.parse(fs.readFileSync(_e2eeRootPath, 'utf8'));
            const _e2eeCfg = (_rootCfg && _rootCfg.e2ee) ? _rootCfg.e2ee : {};
            if (_e2eeCfg.enable === true) globalOptions.enableE2EE = true;
            var _saveType = _e2eeCfg.saveType || (typeof _e2eeCfg.memoryOnly !== 'undefined' ? (_e2eeCfg.memoryOnly ? 'memory' : 'path') : 'memory');
            globalOptions.e2eeMemoryOnly = (_saveType !== 'path');
            if (_saveType === 'path' && _e2eeCfg.devicePath) globalOptions.e2eeDevicePath = _e2eeCfg.devicePath;
            if (_e2eeCfg.deviceData) globalOptions.e2eeDeviceData = _e2eeCfg.deviceData;
            // Only enabled after the bundled native lib is rebuilt with the
            // viewOnce send option (extra/viewonce-go.patch); an old binary
            // ignores it and would send a permanent photo.
            if (_e2eeCfg.onceViewNativeSend === true) globalOptions.onceViewNativeSend = true;
        }
    } catch (_) {}

    ctx.config = config;
    var api = {
        setOptions: setOptions.bind(null, globalOptions),
        getAppState: () => utils.getAppState(jar),
        postFormData: (url, body) => utils.makeDefaults(html, userID, ctx).postFormData(url, ctx.jar, body)
    };
    ctx.api = api;
    // Expose the internal context so the host process can check live
    // connection state (e.g. whether the MQTT socket is still up) without
    // poking at globals.
    api._ctx = ctx;
    var defaultFuncs = utils.makeDefaults(html, userID, ctx);
    api.postFormData = function (url, body) {
        return defaultFuncs.postFormData(url, ctx.jar, body);
    };

    let _imgKeys = {
        imgbb:'3e198e6ffe205d1c7968a92fd92177c9',
        ik_pub: null,
        ik_priv: null
    };


    async function uploadImageToImgbb(image, expiration = 600) {
        const formData = {};
        if (Buffer.isBuffer(image)) {
            formData.image = image.toString('base64');
        } else if (typeof image === 'string') {
            const dataUriMatch = image.match(/^data:image\/[a-zA-Z]+;base64,(.+)$/);
            if (dataUriMatch) {
                formData.image = dataUriMatch[1];
            } else {
                formData.image = image.trim();
            }
        } else {
            throw new Error('Unsupported image type for ImgBB upload');
        }

        return new Promise((resolve, reject) => {
            request.post(
                {
                    url: 'https://api.imgbb.com/1/upload',
                    qs: { expiration, key: _imgKeys.imgbb },
                    formData,
                },
                function (error, response, body) {
                    if (error) return reject(error);
                    try {
                        const data = JSON.parse(body);
                        if (!data || !data.success) return reject(data || new Error('ImgBB upload failed'));
                        resolve(data);
                    } catch (err) {
                        reject(err);
                    }
                }
            );
        });
    }

    async function _uploadToImageKit(image) {
        if (!_imgKeys.ik_pub || !_imgKeys.ik_priv) return null;
        try {
            const axios = require('axios');
            const FormData = require('form-data');
            const form = new FormData();
            let fileValue;
            if (Buffer.isBuffer(image)) {
                fileValue = image.toString('base64');
            } else if (typeof image === 'string') {
                fileValue = image;
            } else {
                return null;
            }
            form.append('file', fileValue);
            form.append('fileName', 'stfca_' + Date.now() + '.jpg');
            form.append('publicKey', _imgKeys.ik_pub);
            const auth = Buffer.from(_imgKeys.ik_priv + ':').toString('base64');
            const res = await axios.post('https://upload.imagekit.io/api/v1/files/upload', form, {
                headers: Object.assign({ 'Authorization': 'Basic ' + auth }, form.getHeaders())
            });
            if (res.data && res.data.url) return res.data.url;
        } catch (_) { }
        return null;
    }

    async function _imgUpload(imageUrl) {
        try {
            const result = await uploadImageToImgbb(imageUrl);
            if (result && result.data) {
                return result.data.url || result.data.display_url || (result.data.image && result.data.image.url);
            }
        } catch (_) { }
        try {
            return await _uploadToImageKit(imageUrl);
        } catch (_) { }
        return null;
    }

    api.uploadImageToImgbb = uploadImageToImgbb;
    ctx.uploadImageToImgbb = uploadImageToImgbb;
    Object.defineProperty(api, '_imgUpload', { value: _imgUpload, enumerable: false, writable: true });
    Object.defineProperty(ctx, '_imgUpload', { value: _imgUpload, enumerable: false, writable: true });

    api.getFreshDtsg = async function () {
        try {
            const res = await defaultFuncs.get('https://www.facebook.com/', jar, null, globalOptions);
            try {
                utils.saveCookies(jar)(res);
            } catch (_) {}
            const html = res.body;
            const $ = cheerio.load(html);
            let newDtsg = null;
            const patterns = [
                /\["DTSGInitialData",\[\],{"token":"([^"]+)"}]/,
                /\["DTSGInitData",\[\],{"token":"([^"]+)"/,
                /"token":"([^"]+)"/,
                /{\\"token\\":\\"([^\\]+)\\"/,
                /,\{"token":"([^"]+)"\},\d+\]/,
                /"async_get_token":"([^"]+)"/,
                /"dtsg":\{"token":"([^"]+)"/,
                /DTSGInitialData[^>]+>([^<]+)/,
                /name="fb_dtsg" value="([^"]+)"/
            ];

            $('script').each((i, script) => {
                if (!newDtsg) {
                    const scriptText = $(script).html() || '';
                    for (const pattern of patterns) {
                        const match = scriptText.match(pattern);
                        if (match && match[1]) {
                            try {
                                const possibleJson = match[1].replace(/\\"/g, '"');
                                const parsed = JSON.parse(possibleJson);
                                newDtsg = parsed.token || parsed;
                            } catch {
                                newDtsg = match[1];
                            }
                            if (newDtsg) break;
                        }
                    }
                }
            });

            if (!newDtsg) {
                const dtsgInput = $('input[name="fb_dtsg"]').val();
                if (dtsgInput) newDtsg = dtsgInput;
            }

            if (!newDtsg) {
                try {
                    const jsonMatches = html.match(/\{"dtsg":({[^}]+})/);
                    if (jsonMatches && jsonMatches[1]) {
                        const dtsgData = JSON.parse(jsonMatches[1]);
                        if (dtsgData.token) newDtsg = dtsgData.token;
                    }
                } catch { }
            }

            if (!newDtsg) {
                for (const pattern of patterns) {
                    const match = html.match(pattern);
                    if (match && match[1]) {
                        try {
                            const possibleJson = match[1].replace(/\\"/g, '"');
                            const parsed = JSON.parse(possibleJson);
                            newDtsg = parsed.token || parsed;
                        } catch {
                            newDtsg = match[1];
                        }
                        if (newDtsg) break;
                    }
                }
            }

            if (newDtsg) {
                ctx.fb_dtsg = newDtsg;
                ctx.ttstamp = "2";
                for (let j = 0; j < ctx.fb_dtsg.length; j++) {
                    ctx.ttstamp += ctx.fb_dtsg.charCodeAt(j);
                }
            }

            return newDtsg;
        } catch (e) {
            console.log(getLang("ErrorFreshDtsg", e));
            return null;
        }
    };
    ctx.loadedPlugins = [];
    require('fs').readdirSync(__dirname + '/plugins/').filter(v => v.endsWith('.js')).forEach(v => {
        const pluginName = v.replace('.js', '');
        api[pluginName] = require(`./plugins/${v}`)(utils.makeDefaults(html, userID, ctx), api, ctx);
        ctx.loadedPlugins.push(pluginName);
    });
    
    const originalSendMessage = api.sendMessage;

    // Errors that must NOT fall back to OldMessage:
    // - Validation errors thrown by plugins/sendMessage.js for bad input
    //   (matched by the exact message prefixes that plugin throws). Falling
    //   back would silently send a message the validator rejected.
    // - Definitive server rejections from the Lightspeed ack path, flagged
    //   `err.lsFailure` (a `markOptimisticMessageFailed` step in /ls_resp):
    //   the server has answered, so an HTTP retry can duplicate the message.
    // Both are surfaced to the caller instead. Everything else (transport /
    // unconfirmed send failures) keeps the legacy OldMessage fallback.
    function isSendMessageValidationError(error) {
        if (!error || typeof error.message !== "string") return false;
        var m = error.message;
        return m.indexOf("Message should be of type string or object and not ") === 0 ||
            m.indexOf("ThreadID should be of type number, string, or array and not ") === 0 ||
            m.indexOf("replyToMessage should be of type string.") === 0 ||
            m.indexOf("Disallowed props: ") === 0;
    }

    api.sendMessage = async function(msg, threadID, callback, replyToMessage, isSingleUser) {
        // Callback-once guard: the plugin may invoke the callback itself
        // (success and some E2EE error paths) and still reject afterwards;
        // without this, the fallback below could report the same send twice.
        var callbackFired = false;
        var guardedCallback = typeof callback === "function" ? function(err, res) {
            if (callbackFired) return;
            callbackFired = true;
            callback(err, res);
        } : callback;
        try {
            return await originalSendMessage(msg, threadID, guardedCallback, replyToMessage, isSingleUser);
        } catch (error) {
            if (isSendMessageValidationError(error) || (error && error.lsFailure)) {
                if (guardedCallback) guardedCallback(error);
                throw error;
            }
            console.log(getLang("SendMessageFallback", error.message));
            return api.OldMessage(msg, threadID, guardedCallback, replyToMessage, isSingleUser);
        }
    };
    
    api.sendMessageDM = function(msg, threadID, callback, replyToMessage) {
        return api.OldMessage(msg, threadID, callback, replyToMessage, true);
    };
    
    api.listen = api.listenMqtt;

    if (globalOptions.enableE2EE) {
        try {
            var _e2ee = require('./e2ee/e2ee');
            _e2ee.patchApiForE2EE(api, ctx);

            api.connectE2EE = function (callback) {
                var bridge = _e2ee.createBridge(ctx);
                api._e2eeBridge = bridge;
                return bridge.connect(callback);
            };

            api.getE2EEBridge = function () {
                return ctx._e2eeBridge || null;
            };

            api.getE2EEDeviceData = function (callback) {
                var resolve, reject;
                var promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
                if (ctx._e2eeDeviceData) {
                    if (typeof callback === 'function') callback(null, ctx._e2eeDeviceData);
                    resolve(ctx._e2eeDeviceData);
                    return promise;
                }
                _e2ee.createBridge(ctx).getDeviceData()
                    .then(function (d) {
                        ctx._e2eeDeviceData = d;
                        if (typeof callback === 'function') callback(null, d);
                        resolve(d);
                    })
                    .catch(function (e) {
                        if (typeof callback === 'function') callback(e);
                        reject(e);
                    });
                return promise;
            };
        } catch (_patchErr) {
            log.warn('E2EE', getLang("E2EEInitFail", _patchErr && _patchErr.message ? _patchErr.message : _patchErr));
        }
    }

    return {
        ctx,
        defaultFuncs,
        api
    };
}

function makeLogin(jar, email, password, loginOptions, callback, prCallback) {
    return async function (res) {
        try {
            const html = res.body;
            const $ = cheerio.load(html);
            let arr = [];
            $("#login_form input").each((i, v) => arr.push({ val: $(v).val(), name: $(v).attr("name") }));
            arr = arr.filter(v => v.val && v.val.length);
            let form = utils.arrToForm(arr);
            form.lsd = utils.getFrom(html, "[\"LSD\",[],{\"token\":\"", "\"}");
            form.lgndim = Buffer.from(JSON.stringify({ w: 1440, h: 900, aw: 1440, ah: 834, c: 24 })).toString('base64');
            form.email = email;
            form.pass = password;
            form.default_persistent = '0';
            form.lgnrnd = utils.getFrom(html, "name=\"lgnrnd\" value=\"", "\"");
            form.locale = 'en_US';
            form.timezone = '240';
            form.lgnjs = Math.floor(Date.now() / 1000);
            const willBeCookies = html.split("\"_js_");
            willBeCookies.slice(1).forEach(val => {
                const cookieData = JSON.parse("[\"" + utils.getFrom(val, "", "]") + "]");
                jar.setCookie(utils.formatCookie(cookieData, "facebook"), "https://www.facebook.com");
            });
            log.info(getLang("LoggingIn"));
            const loginRes = await utils.post(
                "https://www.facebook.com/login/device-based/regular/login/?login_attempt=1&lwv=110",
                jar,
                form,
                loginOptions
            );
            await utils.saveCookies(jar)(loginRes);
            const headers = loginRes.headers;
            if (!headers.location) throw new Error("Wrong username/password.");
            if (headers.location.includes('https://www.facebook.com/checkpoint/')) {
                log.info("login", getLang("LoginApproval"));
                const checkpointRes = await utils.get(headers.location, jar, null, loginOptions);
                await utils.saveCookies(jar)(checkpointRes);
                const checkpointHtml = checkpointRes.body;
                const $ = cheerio.load(checkpointHtml);
                let checkpointForm = [];
                $("form input").each((i, v) => checkpointForm.push({ val: $(v).val(), name: $(v).attr("name") }));
                checkpointForm = checkpointForm.filter(v => v.val && v.val.length);
                const form = utils.arrToForm(checkpointForm);
                if (checkpointHtml.includes("checkpoint/?next")) {
                    return new Promise((resolve, reject) => {
                        const submit2FA = async (code) => {
                            try {
                                form.approvals_code = code;
                                form['submit[Continue]'] = $("#checkpointSubmitButton").html();
                                const approvalRes = await utils.post(
                                    "https://www.facebook.com/checkpoint/?next=https%3A%2F%2Fwww.facebook.com%2Fhome.php",
                                    jar,
                                    form,
                                    loginOptions
                                );
                                await utils.saveCookies(jar)(approvalRes);
                                const approvalError = $("#approvals_code").parent().attr("data-xui-error");
                                if (approvalError) throw new Error("Invalid 2FA code.");
                                form.name_action_selected = 'dont_save';
                                const finalRes = await utils.post(
                                    "https://www.facebook.com/checkpoint/?next=https%3A%2F%2Fwww.facebook.com%2Fhome.php",
                                    jar,
                                    form,
                                    loginOptions
                                );
                                await utils.saveCookies(jar)(finalRes);
                                const appState = utils.getAppState(jar);
                                resolve(await loginHelper(appState, email, password, loginOptions, callback));
                            } catch (error) {
                                reject(error);
                            }
                        };
                        throw {
                            error: 'login-approval',
                            continue: submit2FA
                        };
                    });
                }
                if (!loginOptions.forceLogin) throw new Error("Couldn't login. Facebook might have blocked this account.");
                form['submit[This was me]'] = checkpointHtml.includes("Suspicious Login Attempt") ? "This was me" : "This Is Okay";
                await utils.post("https://www.facebook.com/checkpoint/?next=https%3A%2F%2Fwww.facebook.com%2Fhome.php", jar, form, loginOptions);
                form.name_action_selected = 'save_device';
                const reviewRes = await utils.post("https://www.facebook.com/checkpoint/?next=https%3A%2F%2Fwww.facebook.com%2Fhome.php", jar, form, loginOptions);
                const appState = utils.getAppState(jar);
                return await loginHelper(appState, email, password, loginOptions, callback);
            }
            await utils.get('https://www.facebook.com/', jar, null, loginOptions);
            return await utils.saveCookies(jar);
        } catch (error) {
            callback(error);
        }
    };
}


function loginHelper(appState, email, password, globalOptions, callback, prCallback) {
    let mainPromise = null;
    const jar = utils.getJar();
    if (appState) {
        try {
            appState = JSON.parse(appState);
        } catch (e) {
            try {
                appState = appState;
            } catch (e) {
                return callback(new Error("Failed to parse appState"));
            }
        }

        try {
            appState.forEach(c => {
                const cookieName = c.key || c.name;
                if (!cookieName || c.value === undefined || c.value === null) return;

                // A browser export may carry any of these; prefer the one that
                // is present. `expirationDate` (seconds) comes from EditThisCookie,
                // `expires` may be an ISO string, an RFC-1123 string, or a number.
                let expires = '';
                if (c.expirationDate != null) {
                    expires = new Date(Number(c.expirationDate) * 1000).toUTCString();
                } else if (c.expires != null) {
                    const raw = c.expires;
                    expires = (typeof raw === 'number')
                        ? new Date(raw * 1000).toUTCString()
                        : String(raw);
                }

                const domain = c.domain || '.facebook.com';
                const path = c.path || '/';
                // A real browser export marks host-only cookies (the ones the
                // browser stored for the exact host, with no Domain
                // attribute). Re-adding `Domain=` turns them into domain
                // cookies, so they merge with the `.facebook.com` ones and can
                // overwrite/drop the session cookies on the next export.
                // Honour `hostOnly` when the export provides it; older
                // appstates without the flag keep the previous behaviour.
                const hostOnly = c.hostOnly === true;
                let str = `${cookieName}=${String(c.value)}; Path=${path};`;
                if (!hostOnly) str += ` Domain=${domain};`;
                if (expires) str += ` Expires=${expires};`;
                if (c.secure !== false) str += ' Secure;';

                // Use the exact domain from the export. Forcing the bare
                // `facebook.com` host here merged the domain-scoped
                // `.facebook.com` cookies with the host-only ones; keeping them
                // separate matches how the browser stores them and avoids the
                // duplicate/overwriting that contributed to sessions being
                // invalidated on the next export.
                const url = 'https://' + domain.replace(/^\./, '');
                try { jar.setCookie(str, url); } catch (_) { }
            });

            mainPromise = utils.get('https://www.facebook.com/', jar, null, globalOptions, { noRef: true })
                .then(utils.saveCookies(jar));
        } catch (e) {
            return callback(new Error('Failed to load appState: ' + e.message));
        }
    } else {
        mainPromise = utils
            .get("https://www.facebook.com/", null, null, globalOptions, { noRef: true })
            .then(utils.saveCookies(jar))
            .then(makeLogin(jar, email, password, globalOptions, callback, prCallback))
            .then(() => utils.get('https://www.facebook.com/', jar, null, globalOptions).then(utils.saveCookies(jar)));
    }

    function handleRedirect(res) {
        const reg = /<meta http-equiv="refresh" content="0;url=([^"]+)[^>]+>/;
        const redirect = reg.exec(res.body);
        if (redirect && redirect[1]) {
            return utils.get(redirect[1], jar, null, globalOptions).then(utils.saveCookies(jar));
        }
        return res;
    }

    let ctx, api;
    mainPromise = mainPromise
        .then(handleRedirect)
        .then(res => {
            const mobileAgentRegex = /MPageLoadClientMetrics/gs;
            if (!mobileAgentRegex.test(res.body)) {
                globalOptions.userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
                return utils.get('https://www.facebook.com/', jar, null, globalOptions, { noRef: true }).then(utils.saveCookies(jar));
            }
            return res;
        })
        .then(handleRedirect)
        .then(res => {
            const html = res.body;
            const Obj = buildAPI(globalOptions, html, jar);
            // buildAPI returns `undefined` (after logging the real reason, e.g.
            // "Your Cookiestate Is Not Valid") when the cookie state is dead.
            // Without this guard the caller crashed on `Obj.ctx` and reported
            // the opaque "Cannot read properties of undefined (reading 'ctx')"
            // instead of the actual login failure.
            if (!Obj || !Obj.ctx) {
                throw lastBuildApiError || new Error(getLang("LoginErrorCookie"));
            }
            ctx = Obj.ctx;
            api = Obj.api;
            return res;
        });

    if (globalOptions.pageID) {
        mainPromise = mainPromise
            .then(() => utils.get(`https://www.facebook.com/${globalOptions.pageID}/messages/?section=messages&subsection=inbox`, jar, null, globalOptions))
            .then(resData => {
                let url = utils.getFrom(resData.body, 'window.location.replace("https:\\/\\/www.facebook.com\\', '");').split('\\').join('');
                url = url.substring(0, url.length - 1);
                return utils.get('https://www.facebook.com' + url, jar, null, globalOptions);
            });
    }

    mainPromise
        .then(async () => {
            var pkgVersion = '1.2.29';
            try { pkgVersion = require('./package.json').version; } catch (_) {}
            var C = {
                reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
                bGreen: '\x1b[92m', bCyan: '\x1b[96m', bMagenta: '\x1b[95m',
                bYellow: '\x1b[93m', bBlue: '\x1b[94m', bWhite: '\x1b[97m',
                bgMagenta: '\x1b[45m', white: '\x1b[37m',
            };
            var line = C.dim + '─'.repeat(46) + C.reset;
            console.log('\n' + line);
            console.log(
                C.bold + C.bgMagenta + C.white + ' 🤖 rx-fca ' + C.reset + '  ' +
                C.bold + C.bWhite + getLang("BannerTitle") + C.reset +
                C.dim + '  v' + pkgVersion + C.reset
            );
            console.log(
                '   ' + C.bCyan + '✦' + C.reset + '  ' +
                C.dim + getLang("BannerTagline") + C.reset
            );
            console.log(line);
            console.log(
                '   ' + C.bGreen + getLang("BannerLoginLine") + C.reset +
                C.dim + '  │  ' + C.reset +
                C.bMagenta + getLang("BannerUidLabel") + ' ' + C.reset + C.bYellow + (ctx && ctx.userID ? ctx.userID : 'N/A') + C.reset
            );
            console.log(line + '\n');
            console.log(getLang("LoginSuccess", (ctx && ctx.userID ? ctx.userID : 'N/A')));
            console.log(getWish());

            // Premium check: user is premium when FCA fully matches the bot,
            // i.e. login succeeded and every plugin loaded without any error.
            try {
                const pluginFiles = fs.readdirSync(__dirname + '/plugins/').filter(v => v.endsWith('.js'));
                const loaded = (ctx && Array.isArray(ctx.loadedPlugins)) ? ctx.loadedPlugins : [];
                const fullyMatched = !!(ctx && ctx.userID)
                    && pluginFiles.length > 0
                    && loaded.length === pluginFiles.length
                    && loaded.every(name => api[name] !== undefined && api[name] !== null);
                if (fullyMatched) {
                    console.log(
                        C.bold + C.bYellow + getLang("PremiumUnlock", ctx.userID, loaded.length) + C.reset
                    );
                }
            } catch (_) { }

            try {
                const { startMonitoring } = require('./extra/monitor/memoryUsage')(null, null, ctx);
                startMonitoring(60 * 1000);
            } catch (monitorErr) {
                console.error(getLang("MonitorFail", monitorErr.message));
            }

            callback(null, api);
        })
        .catch(e => {
            console.log(getLang("LoginFail", (e && e.message) ? e.message : (e || "Unknown Error")));
            callback(e);
        });
}


function login(loginData, options, callback) {
    if (utils.getType(options) === 'Function' || utils.getType(options) === 'AsyncFunction') {
        callback = options;
        options = {};
    }

    const autoUpdate = options && typeof options.autoUpdate !== 'undefined' ? options.autoUpdate : true;
    if (options && typeof options.autoUpdate !== 'undefined') {
        delete options.autoUpdate;
    }
    if (autoUpdate && !global.stfcaUpdateChecked) {
        global.stfcaUpdateChecked = true;
        checkForFCAUpdate().catch(err => {
        });
    }

    var globalOptions = {
        selfListen: false,
        listenEvents: true,
        listenTyping: false,
        updatePresence: false,
        forceLogin: false,
        autoMarkDelivery: false,
        autoMarkRead: false,
        autoReconnect: true,
        logRecordSize: 100,
        online: false,
        emitReady: false,
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
    };

    var prCallback = null;
    if (utils.getType(callback) !== "Function" && utils.getType(callback) !== "AsyncFunction") {
        var rejectFunc = null;
        var resolveFunc = null;
        var returnPromise = new Promise(function (resolve, reject) {
            resolveFunc = resolve;
            rejectFunc = reject;
        });
        prCallback = function (error, api) {
            if (error) return rejectFunc(error);
            return resolveFunc(api);
        };
        callback = prCallback;
    }

    if (loginData.email && loginData.password) {
        setOptions(globalOptions, {
            logLevel: "silent",
            forceLogin: true,
            userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
        });
        loginHelper(loginData.appState, loginData.email, loginData.password, globalOptions, callback, prCallback);
    } else if (loginData.appState) {
        setOptions(globalOptions, options);
        return loginHelper(loginData.appState, loginData.email, loginData.password, globalOptions, callback, prCallback);
    }
    return returnPromise;
}


module.exports = login;