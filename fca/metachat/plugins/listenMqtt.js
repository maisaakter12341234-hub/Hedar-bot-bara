/* eslint-disable no-redeclare */
"use strict";
var utils = require("../utils");
var log = require("npmlog");
var mqtt = require('mqtt');
var WebSocket = require('ws');
var Transform = require('stream').Transform;
const EventEmitter = require('events');
var e2eeBridge = require("../e2ee/e2ee");
var fs = require('fs');

// Writes the current (freshly-refreshed) appState to disk, if the user
// configured `appStateFile` in globalOptions. Best-effort: never throws,
// only logs a warning on failure so it can't take down the reconnect flow.
function persistAppStateIfConfigured(ctx, api, tag) {
    try {
        if (!ctx.globalOptions || !ctx.globalOptions.appStateFile) return;
        if (typeof api.getAppState !== "function") return;
        var freshAppState = api.getAppState();
        if (!freshAppState || !freshAppState.length) return;
        // Never overwrite a good appstate with a session-less export. When
        // Facebook has invalidated the session, `getAppState()` comes back
        // without `c_user`/`xs` (or with them set to "deleted"). Writing that
        // destroys the only copy of the credentials and every later restart
        // fails to log in — which surfaces to the user as a random logout.
        // main.js already guards its write the same way; this background
        // refresh path (session keeper / proactive refresh / reconnect) must too.
        var getVal = function (name) {
            var c = freshAppState.find(function (x) { return (x.key || x.name) === name; });
            return c ? String(c.value) : null;
        };
        var cUser = getVal("c_user"), xs = getVal("xs");
        var hasSession = cUser && xs && cUser !== "deleted" && xs !== "deleted" && /^\d+$/.test(cUser);
        if (!hasSession) {
            log.warn(tag || "listenMqtt", "Refusing to persist appState — exported session is missing c_user/xs (session looks invalidated).");
            return;
        }
        fs.writeFile(ctx.globalOptions.appStateFile, JSON.stringify(freshAppState, null, 2), function (err) {
            if (err) {
                log.warn(tag || "listenMqtt", "Failed to persist appState to disk: " + err.message);
            } else {
                log.info(tag || "listenMqtt", "appState written to " + ctx.globalOptions.appStateFile);
            }
        });
    } catch (e) {
        log.warn(tag || "listenMqtt", "Failed to persist appState to disk: " + (e && e.message ? e.message : e));
    }
}

// ─── fb_dtsg freshness ───────────────────────────────────────────────────────
// `fb_dtsg` is a CSRF token that stays valid for days (the plugin's own docs
// say "refresh every 48h or less"). Refreshing it means a full mobile page load
// of m.facebook.com, so doing it on every session-keeper tick and every
// proactive reconnect added ~6-8 page loads per 8h from the bot's host — for no
// benefit. Only fetch a new token when the current one is genuinely old (or
// missing), and let the callers that *did* hit an auth error force it.
var FB_DTSG_MAX_AGE_MS = 12 * 60 * 60 * 1000;

function fbDtsgIsStale(ctx) {
    if (!ctx || !ctx.fb_dtsg) return true;
    return (Date.now() - (ctx._fbDtsgAt || 0)) > FB_DTSG_MAX_AGE_MS;
}

function refreshDtsgIfStale(ctx, api, tag) {
    if (!fbDtsgIsStale(ctx)) return Promise.resolve();
    if (typeof api.getFreshDtsg !== "function") return Promise.resolve();
    return api.getFreshDtsg().then(function (freshDtsg) {
        if (!freshDtsg) return;
        ctx.fb_dtsg = freshDtsg;
        ctx.ttstamp = "2";
        for (var j = 0; j < ctx.fb_dtsg.length; j++) ctx.ttstamp += ctx.fb_dtsg.charCodeAt(j);
        ctx._fbDtsgAt = Date.now();
        log.info(tag || "listenMqtt", "fb_dtsg refreshed (token was stale).");
    });
}

// Recovery path: the token may be the reason a request failed, so ignore the
// age gate — but rate-limit it. getSeqID retries five times in ~15s and the
// persistent retry runs every 30-120s; without a floor each attempt would be
// another full m.facebook.com page load.
var FB_DTSG_FORCE_MIN_MS = 60 * 1000;

function forceRefreshDtsg(ctx, api, tag) {
    if (Date.now() - (ctx._fbDtsgForcedAt || 0) < FB_DTSG_FORCE_MIN_MS) return Promise.resolve();
    ctx._fbDtsgForcedAt = Date.now();
    if (typeof api.getFreshDtsg !== "function") return Promise.resolve();
    return api.getFreshDtsg().then(function (freshDtsg) {
        if (!freshDtsg) {
            log.warn(tag || "listenMqtt", "Failed to retrieve a fresh fb_dtsg token.");
            return;
        }
        ctx.fb_dtsg = freshDtsg;
        ctx.ttstamp = "2";
        for (var j = 0; j < ctx.fb_dtsg.length; j++) ctx.ttstamp += ctx.fb_dtsg.charCodeAt(j);
        ctx._fbDtsgAt = Date.now();
        log.info(tag || "listenMqtt", "fb_dtsg force-refreshed after a failure.");
    });
}

// ─── Connect-sequence logging (spinner / banner / e2ee bridge frames) ─────────
// Extracted into extra/connectionFrame.js — this file just calls into it.
// ─── Duplicate-event guard ───────────────────────────────────────────────────
// Facebook sometimes sends the same event (same threadID + messageID) 2-3
// times in quick succession. Wrapping globalCallback with this guard lets the
// first occurrence through and skips the rest (logged with [ MARI -FCA ]).
var eventGuard = require("../extra/monitor/eventGuard");

var connFrame = require("../extra/connectionFrame");
var startMqttSpinner   = connFrame.startMqttSpinner;
var stopMqttSpinner    = connFrame.stopMqttSpinner;
var printMqttBanner    = connFrame.printMqttBanner;
var printE2EEConnecting = connFrame.printE2EEConnecting;
var printE2EEConnected  = connFrame.printE2EEConnected;
var printE2EEError      = connFrame.printE2EEError;
var printConnectionDropped = connFrame.printConnectionDropped;
var printSessionRefreshing = connFrame.printSessionRefreshing;
var printReconnectError    = connFrame.printReconnectError;
var printRetrying          = connFrame.printRetrying;
var printPersistentRetry   = connFrame.printPersistentRetry;

// printReconnectError prints `err.message` when present and String(err)
// otherwise — which turns the plain-object errors thrown in this file
// ({ error: "...", res: ... }, GraphQL error arrays) into a useless
// "[object Object]". Format errors into a readable string before logging.
function formatReconnectErr(err) {
    if (!err) return String(err);
    if (typeof err === "string") return err;
    if (err.message) return err.message;
    if (err.error) return typeof err.error === "string" ? err.error : formatReconnectErr(err.error);
    try { return JSON.stringify(err); } catch (_) { return String(err); }
}

/**
 * Facebook sends non-standard MQTT packets where PUBACK/SUBACK have
 * non-zero reserved flag bits (e.g. 0x4F instead of 0x40).
 * mqtt-packet strictly rejects these. This transform stream patches
 * the first byte of each MQTT frame to clear the lower nibble (flags),
 * keeping only the packet type (upper nibble).
 *
 * MQTT fixed header: byte[0] = (type << 4) | flags
 * For PUBACK (type=4): valid = 0x40, FB may send 0x4F → we clear to 0x40
 */
function createMqttPatchStream() {
    var buf = null;

    // Walk frame by frame. For types that must have flags=0 per the MQTT spec
    // (CONNACK=2, PUBACK=4, SUBACK=9, UNSUBACK=11, PINGRESP=13), clear the
    // lower nibble that Facebook sets to non-zero values.
    var stream = new Transform({
        transform: function (chunk, encoding, callback) {
            if (!Buffer.isBuffer(chunk)) chunk = Buffer.from(chunk, encoding);

            // Prepend any leftover bytes from the previous chunk
            var out;
            if (buf) {
                out = Buffer.concat([buf, chunk]);
                buf = null;
            } else {
                out = Buffer.from(chunk);
            }

            var i = 0;
            while (i < out.length) {
                var b = out[i];
                var type = (b >> 4) & 0x0F;
                var flags = b & 0x0F;
                // Types that MUST have flags=0:
                if (flags !== 0 && (type === 4 || type === 9 || type === 11 || type === 13 || type === 2)) {
                    out[i] = (b & 0xF0); // clear lower nibble
                }
                // Skip past this frame: read the varint length
                i++;
                var multiplier = 1;
                var frameLen = 0;
                var lenOk = false;
                while (i < out.length) {
                    var lb = out[i++];
                    frameLen += (lb & 0x7F) * multiplier;
                    multiplier *= 128;
                    if ((lb & 0x80) === 0) { lenOk = true; break; }
                    if (multiplier > 128 * 128 * 128) break; // malformed
                }
                if (!lenOk) {
                    // Incomplete frame — save remainder for next chunk
                    buf = out.slice(i - 1);
                    out = out.slice(0, i - 1);
                    break;
                }
                i += frameLen;
            }

            callback(null, out);
        },
        flush: function (callback) {
            if (buf && buf.length > 0) callback(null, buf);
            else callback();
            buf = null;
        }
    });
    return stream;
}

var identity = function () { };
var form = {};
var getSeqID = function () { };
var refreshSessionAndReconnect = function () { };

var topics = [
    "/legacy_web",
    "/webrtc",
    "/rtc_multi",
    "/onevc",
    "/br_sr",
    "/sr_res",
    "/t_ms",
    "/thread_typing",
    "/orca_typing_notifications",
    "/notify_disconnect",
    "/orca_presence",
    "/inbox",
    "/mercury",
    "/messaging_events",
    "/orca_message_notifications",
    "/pp",
    "/webrtc_response",
    "/ls_resp"
];

function sanitizeHeaderValue(value) {
    if (value === null || value === undefined) return "";
    var str = String(value);
    if (str.trim().startsWith("[") && str.trim().endsWith("]")) {
        try {
            var parsed = JSON.parse(str);
            if (Array.isArray(parsed)) return "";
        } catch (_) { }
    }
    str = str.replace(/[\x00-\x08\x0B-\x0C\x0E-\x1F\x7F\r\n\[\]]/g, "").trim();
    return str;
}

// Detach and end the current MQTT client in one step. Listeners are removed
// *before* `end()` so the client's own 'close'/'error' handlers can't fire and
// kick off a second reconnect while we're deliberately replacing it.
function detachAndEnd(ctx, hard) {
    if (ctx && ctx._tmsTimeout) {
        clearTimeout(ctx._tmsTimeout);
        ctx._tmsTimeout = undefined;
    }
    if (ctx) ctx._recreateSyncQueue = undefined;
    // On a deliberate stop (not a routine reconnect) also tear down the E2EE
    // bridge; on reconnects the bridge is reused via ctx._e2eeBridge.
    if (ctx && ctx._listening === false && ctx._e2eeBridge && typeof ctx._e2eeBridge.disconnect === "function") {
        try {
            var disc = ctx._e2eeBridge.disconnect();
            if (disc && typeof disc.catch === "function") disc.catch(function () { });
        } catch (_) { }
    }
    var client = ctx && ctx.mqttClient;
    if (!client) return;
    ctx.mqttClient = undefined;
    if (global.mqttClient === client) global.mqttClient = undefined;
    try { client.removeAllListeners(); } catch (_) { }
    // removeAllListeners() also removed the 'error' listener — a dying client
    // can still emit a late 'error' (e.g. "connack timeout" while end() is in
    // flight), and an 'error' event with no listener crashes the process.
    // Attach a no-op so late emissions from the corpse are always swallowed.
    try { client.on('error', function () { }); } catch (_) { }
    try { client.end(hard !== false); } catch (_) { }
}

function listenMqtt(defaultFuncs, api, ctx, globalCallback) {
    // ── Single-socket guarantee ──────────────────────────────────────────────
    // Every path into a fresh connection (initial listen, auto-reconnect,
    // proactive refresh, or the external refresh in main.js) goes through here.
    // Tear down any previous client first, otherwise the old and new sockets
    // stay live at the same time — the same event is delivered twice and the
    // abandoned client leaks (its 'close'/'error' handlers would also trigger a
    // second reconnect, causing a reconnect storm that looks like a logout).
    detachAndEnd(ctx, true);

    var chatOn = ctx.globalOptions.online;
    var foreground = false;
    // Persist the MQTT device identity on ctx: a real browser reuses its
    // GUID/session across reconnects, while a fresh random pair on every
    // reconnect looks like a brand-new login each time.
    if (!ctx._mqttSessionId) ctx._mqttSessionId = Math.floor(Math.random() * 9007199254740991) + 1;
    if (!ctx._mqttGuid) ctx._mqttGuid = utils.getGUID();
    var sessionID = ctx._mqttSessionId;
    var GUID = ctx._mqttGuid;

    var username = {
        u: ctx.userID,
        s: sessionID,
        chat_on: chatOn,
        fg: foreground,
        d: GUID,
        ct: 'websocket',
        aid: '219994525426954',
        aids: null,
        mqtt_sid: '',
        cp: 3,
        ecp: 10,
        st: [],
        pm: [],
        dc: '',
        no_auto_fg: true,
        gas: null,
        pack: [],
        p: null,
        php_override: ""
    };

    var cookies = ctx.jar.getCookies("https://www.facebook.com").join("; ");
    var host;
    if (ctx.mqttEndpoint) {
        // Ensure no duplicate sid/cid — strip any existing ones then append fresh
        var baseEndpoint = ctx.mqttEndpoint
            .replace(/[?&]sid=[^&]*/g, '')
            .replace(/[?&]cid=[^&]*/g, '');
        // Re-attach the ? if it was stripped along with the first param
        if (baseEndpoint.indexOf('?') === -1 && ctx.mqttEndpoint.indexOf('?') !== -1) {
            baseEndpoint = baseEndpoint.replace(/&/, '?');
        }
        var sep = baseEndpoint.indexOf('?') === -1 ? '?' : '&';
        host = baseEndpoint + sep + "sid=" + sessionID + "&cid=" + GUID;
    } else if (ctx.region) {
        host = "wss://edge-chat.facebook.com/chat?region=" + ctx.region.toLowerCase() + "&sid=" + sessionID + "&cid=" + GUID;
    } else {
        host = "wss://edge-chat.facebook.com/chat?sid=" + sessionID + "&cid=" + GUID;
    }

    var ua = ctx.globalOptions.userAgent ||
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

    // Determine correct Client Hints based on active User-Agent for WebSocket
    var platform = '"Windows"';
    var secChUa = '"Chromium";v="125", "Not.A/Brand";v="24", "Google Chrome";v="125"';

    if (ua.includes("Macintosh") || ua.includes("Mac OS X")) {
        platform = '"macOS"';
        if (ua.includes("Safari") && !ua.includes("Chrome") && !ua.includes("Chromium")) {
            secChUa = '"Safari";v="18", "Not;A=Brand";v="24"';
        } else {
            secChUa = '"Chromium";v="125", "Not.A/Brand";v="24", "Google Chrome";v="125"';
        }
    } else if (ua.includes("Linux")) {
        platform = '"Linux"';
        secChUa = '"Chromium";v="125", "Not.A/Brand";v="24", "Google Chrome";v="125"';
    } else if (ua.includes("iPhone") || ua.includes("iPad")) {
        platform = '"iOS"';
        secChUa = '"Safari";v="18", "Not;A=Brand";v="24"';
    } else if (ua.includes("Android")) {
        platform = '"Android"';
        secChUa = '"Chromium";v="125", "Not.A/Brand";v="24", "Google Chrome";v="125"';
    } else {
        var chromeVersionMatch = ua.match(/Chrome\/(\d+)/);
        if (chromeVersionMatch) {
            var ver = chromeVersionMatch[1];
            secChUa = '"Chromium";v="' + ver + '", "Not;A/Brand";v="24", "Google Chrome";v="' + ver + '"';
        }
    }

    var wsHost;
    try { wsHost = new URL(host).host; } catch (_) { wsHost = "edge-chat.facebook.com"; }

    var wsHeaders = {
        Cookie: sanitizeHeaderValue(cookies),
        Origin: "https://www.facebook.com",
        "User-Agent": sanitizeHeaderValue(ua),
        Referer: "https://www.facebook.com/",
        Host: wsHost,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Extensions": "permessage-deflate; client_max_window_bits",
        "Accept-Language": "en-US,en;q=0.9",
        "Accept-Encoding": "gzip, deflate",
        "sec-ch-ua": secChUa,
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": platform,
        "Cache-Control": "no-cache",
        Pragma: "no-cache"
    };

    if (ctx.region) wsHeaders["X-MSGR-Region"] = sanitizeHeaderValue(ctx.region);

    var wsOptions = {
        headers: wsHeaders,
        origin: "https://www.facebook.com",
        protocolVersion: 13,
        binaryType: "arraybuffer"
    };

    // Explicit globalOptions.proxy wins; otherwise fall back to the standard
    // env proxy vars. Without this, environments that export https_proxy
    // (hosting panels, sandboxes) connect the WebSocket directly, the proxy
    // answers the TLS handshake with plain HTTP, and the socket dies with
    // "EPROTO ... wrong version number".
    var proxyUrl = typeof ctx.globalOptions.proxy !== "undefined"
        ? ctx.globalOptions.proxy
        : (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy);
    if (proxyUrl) {
        var { HttpsProxyAgent } = require('https-proxy-agent');
        wsOptions.agent = new HttpsProxyAgent(proxyUrl);
    }

    var mqttOptions = {
        clientId: "mqttwsclient",
        protocolId: "MQIsdp",
        protocolVersion: 3,
        username: JSON.stringify(username),
        clean: true,
        keepalive: 30,
        reschedulePings: true,
        reconnectPeriod: 0,
        connectTimeout: 20000
    };

    // Use MqttClient with a proper Duplex:
    //   Write side: mqtt → duplex.write → wsStream.write → WebSocket (send to FB)
    //   Read side:  WebSocket msg → wsStream readable → patcher (fix FB header bits) → duplex.push → mqtt reads
    function buildStream() {
        var Duplex = require('stream').Duplex;
        var ws = new WebSocket(host, wsOptions);
        ws.on('error', function (err) {
            // Log instead of swallowing: a silent ws error leaves only a
            // mysterious disconnect downstream with no diagnosable cause.
            log.warn("listenMqtt", "WebSocket error: " + (err && err.message ? err.message : err));
        });

        var wsStream = WebSocket.createWebSocketStream(ws, { objectMode: false });
        var patcher = createMqttPatchStream();

        // Wire: wsStream readable → patcher → push into duplex
        wsStream.pipe(patcher);

        var duplex = new Duplex({
            read: function () { },
            write: function (chunk, enc, cb) {
                wsStream.write(chunk, enc, cb);
            },
            final: function (cb) {
                wsStream.end(cb);
            },
            destroy: function (err, cb) {
                try { wsStream.destroy(err); } catch (_) { }
                try {
                    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
                        ws.terminate();
                    }
                } catch (_) { }
                cb(err);
            }
        });

        patcher.on('data', function (data) {
            ctx.lastMqttActivity = Date.now();
            if (!duplex.destroyed) duplex.push(data);
        });
        patcher.on('end', function () {
            if (!duplex.destroyed) duplex.push(null);
        });
        patcher.on('error', function (e) {
            if (!duplex.destroyed) duplex.destroy(e);
        });
        wsStream.on('error', function (e) {
            if (!duplex.destroyed) duplex.destroy(e);
        });

        return duplex;
    }

    startMqttSpinner(ctx.region);

    ctx.mqttClient = new mqtt.MqttClient(buildStream, mqttOptions);
    global.mqttClient = ctx.mqttClient;

    var mqttClient = ctx.mqttClient;

    // Only one reconnect may be scheduled per socket. `_reconnecting` guards
    // this socket's own handlers; `ctx._reconnectTimer` guards across sockets so
    // a burst of error/close/offline events can never spawn parallel reconnects
    // (which previously opened several sockets at once and looked like a logout).
    var _reconnecting = false;

    function _scheduleReconnect(reason, errMessage) {
        if (_reconnecting) return;
        // Don't resurrect a listener that was deliberately stopped — an
        // in-flight error/close could otherwise fire after stopListening() and
        // reopen a socket the user asked us to tear down.
        if (ctx._listening === false) return;
        _reconnecting = true;
        stopMqttSpinner();
        if (errMessage) printReconnectError(reason, errMessage);
        else printConnectionDropped(reason);
        detachAndEnd(ctx, true); // remove listeners first so no further drops fire
        if (ctx.globalOptions.autoReconnect) {
            if (ctx._reconnectTimer) return;
            // Exponential backoff across reconnects. A flat 1s retry, repeated
            // while Facebook is refusing the socket, is a request storm: each
            // attempt re-runs getSeqID (a GraphQL login check) and can look like
            // a burst of new logins, which is what Facebook reacts to by
            // invalidating the session. The delay is stored on ctx so it
            // survives the new listenMqtt() call and only resets once a session
            // is re-validated (see getSeqID).
            var delay = ctx._reconnectDelay || 1000;
            ctx._reconnectDelay = Math.min(delay * 2, 60000);
            ctx._reconnectTimer = setTimeout(function () {
                ctx._reconnectTimer = undefined;
                refreshSessionAndReconnect();
            }, delay);
        } else {
            globalCallback({ type: "stop_listen", error: reason + (errMessage ? ": " + errMessage : "") }, null);
        }
    }

    mqttClient.on('error', function (err) { _scheduleReconnect("MQTT connection error", err && err.message ? err.message : String(err)); });
    function _handleDrop(reason) { _scheduleReconnect("Connection lost: " + reason); }

    mqttClient.on('close', function () { _handleDrop("close"); });
    mqttClient.on('offline', function () { _handleDrop("offline"); });
    mqttClient.on('reconnect', function () { });

    mqttClient.on('connect', function () {
        // The silence clock restarts only when a socket actually connects —
        // resetting it before a reconnect attempt would hide a failed
        // reconnect for another full heartbeat window.
        ctx.lastMqttActivity = Date.now();
        topics.forEach(function (topic) { mqttClient.subscribe(topic); });

        printMqttBanner(ctx.region, ctx.globalOptions.autoReconnect);

        // Creates a fresh sync queue on the *current* socket. Used for a first
        // connect, when resuming via get_diffs yields no /t_ms, and when the
        // server reports a dead queue (errorCode). Doing this on the same
        // socket is what avoids a reconnect loop: a new socket cannot resume
        // the previous queue, so retrying get_diffs after a reconnect never
        // produces /t_ms.
        function publishCreateQueue() {
            if (ctx.mqttClient !== mqttClient) return;
            ctx.syncToken = undefined;
            var q = {
                sync_api_version: 10,
                max_deltas_able_to_process: 1000,
                delta_batch_size: 500,
                encoding: "JSON",
                entity_fbid: ctx.userID,
                initial_titan_sequence_id: ctx.lastSeqId,
                device_params: null,
            };
            mqttClient.publish("/messenger_sync_create_queue", JSON.stringify(q), { qos: 1, retain: false });
        }

        // Stored on ctx so stopListening()/detachAndEnd() can cancel it — a
        // local timer kept firing after an explicit stop and resurrected the
        // listener.
        function armSyncWatchdog(resumed) {
            if (ctx._tmsTimeout) clearTimeout(ctx._tmsTimeout);
            ctx._tmsTimeout = setTimeout(function () {
                ctx._tmsTimeout = undefined;
                if (ctx._listening === false) return;
                if (ctx.mqttClient !== mqttClient) return;
                if (resumed) {
                    // Facebook silently ignores messenger_sync_get_diffs on a
                    // fresh socket when the saved queue is gone. Retrying it
                    // (or reconnecting and retrying) never produces /t_ms, so
                    // the old 30s timeout turned every drop into an endless
                    // reconnect loop — a new chat socket every 30s is exactly
                    // what Facebook treats as repeated logins (logout/lock).
                    // Recreate the queue on this socket instead.
                    log.warn("listenMqtt", "No /t_ms for messenger_sync_get_diffs within 15s — recreating the sync queue on the same socket.");
                    publishCreateQueue();
                    armSyncWatchdog(false);
                    return;
                }
                // 30s (not 5s): a slow first sync on a big inbox is not a
                // dead socket. Failure goes through _scheduleReconnect so it
                // gets the same exponential backoff as any other drop.
                _scheduleReconnect("No /t_ms sync response within 30s");
            }, resumed ? 15000 : 30000);
        }

        ctx._recreateSyncQueue = function () {
            publishCreateQueue();
            armSyncWatchdog(false);
        };

        if (ctx.syncToken) {
            mqttClient.publish("/messenger_sync_get_diffs", JSON.stringify({
                sync_api_version: 10,
                max_deltas_able_to_process: 1000,
                delta_batch_size: 500,
                encoding: "JSON",
                entity_fbid: ctx.userID,
                last_seq_id: ctx.lastSeqId,
                sync_token: ctx.syncToken,
            }), { qos: 1, retain: false });
            armSyncWatchdog(true);
        } else {
            publishCreateQueue();
            armSyncWatchdog(false);
        }

        ctx.tmsWait = function () {
            if (ctx._tmsTimeout) {
                clearTimeout(ctx._tmsTimeout);
                ctx._tmsTimeout = undefined;
            }
            if (ctx.globalOptions.emitReady) globalCallback({ type: "ready", error: null });
            delete ctx.tmsWait;

            // ── E2EE bridge init ──────────────────────────────────────────────────
            ctx._globalCallback = globalCallback;
            if (ctx.globalOptions.enableE2EE === true) {
                // One bridge per ctx, reused across reconnects — creating a
                // new bridge per socket accumulated bridges all forwarding
                // into the same callback (duplicate e2ee_* events).
                var bridge = ctx._e2eeBridge || e2eeBridge.createBridge(ctx);
                ctx._e2eeBridge = bridge;
                if (global.GoatBot) global.GoatBot._e2eeBridge = bridge;
                if (typeof bridge.isConnected === "function" && bridge.isConnected()) {
                    // Already connected from a previous socket — nothing to do.
                } else {
                    printE2EEConnecting();
                    bridge.connect(function (err, msg) {
                        if (err && !bridge._e2eeConnected) {
                            printE2EEError('E2EE Bridge error', err);
                        } else if (!bridge._e2eeConnected) {
                            bridge._e2eeConnected = true;
                            printE2EEConnected();
                        }
                        globalCallback(err, msg);
                    }).catch(function (err) {
                        printE2EEError('E2EE Bridge connect error', err);
                    });
                }
            } else {
                if (global.GoatBot) global.GoatBot._e2eeBridge = null;
            }
            // ── end E2EE bridge init ──────────────────────────────────────────────
        };
    });

    mqttClient.on('message', function (topic, message) {
        ctx.lastMqttActivity = Date.now();
        var gc = eventGuard.wrap(globalCallback);
        try {
            var jsonMessage;
            try {
                jsonMessage = JSON.parse(message.toString());
            } catch (ex) {
                return log.error("listenMqtt", ex);
            }

            if (topic === "/t_ms") {
                // A queue error (e.g. ERROR_QUEUE_OVERFLOW) means this queue
                // will not deliver deltas any more. Recreate it on the same
                // socket; a fresh queue is the only recovery.
                if (jsonMessage.errorCode) {
                    log.warn("listenMqtt", "Sync queue error (" + jsonMessage.errorCode + ") — recreating queue.");
                    if (typeof ctx._recreateSyncQueue === "function") ctx._recreateSyncQueue();
                    return;
                }
                if (ctx.tmsWait && typeof ctx.tmsWait === "function") ctx.tmsWait();

                // Token rotation and seq tracking are independent: a packet
                // can carry a fresh syncToken without firstDeltaSeqId, and
                // lastSeqId must never move backwards on out-of-order packets.
                if (jsonMessage.syncToken) {
                    ctx.syncToken = jsonMessage.syncToken;
                }

                if (jsonMessage.firstDeltaSeqId) {
                    ctx.lastSeqId = Math.max(Number(ctx.lastSeqId) || 0, Number(jsonMessage.firstDeltaSeqId));
                }

                if (jsonMessage.lastIssuedSeqId) {
                    ctx.lastSeqId = Math.max(Number(ctx.lastSeqId) || 0, Number(jsonMessage.lastIssuedSeqId));
                }

                for (var i in jsonMessage.deltas) {
                    var delta = jsonMessage.deltas[i];
                    try {
                        parseDelta(defaultFuncs, api, ctx, gc, { "delta": delta });
                    } catch (deltaErr) {
                        log.error("parseDelta", "Error parsing delta: " + (deltaErr.message || deltaErr));
                    }
                }
            } else if (topic === "/thread_typing" || topic === "/orca_typing_notifications") {
                var typ = {
                    type: "typ",
                    isTyping: !!jsonMessage.state,
                    from: jsonMessage.sender_fbid.toString(),
                    threadID: utils.formatID((jsonMessage.thread || jsonMessage.sender_fbid).toString())
                };
                (function () { gc(null, typ); })();
            } else if (topic === "/orca_presence") {
                if (ctx.globalOptions.updatePresence) {
                    for (var i in jsonMessage.list) {
                        try {
                            var data = jsonMessage.list[i];
                            var presence = {
                                type: "presence",
                                userID: data["u"].toString(),
                                timestamp: data["l"] * 1000,
                                statuses: data["p"]
                            };
                            (function () { gc(null, presence); })();
                        } catch (presenceErr) {
                            log.error("listenMqtt", "Error parsing presence data: " + (presenceErr.message || presenceErr));
                        }
                    }
                }
            }
        } catch (globalMsgErr) {
            log.error("listenMqtt", "Unexpected error in MQTT message handler: " + (globalMsgErr.message || globalMsgErr));
        }
    });
}

function attachImageUrlToAttachment(api, attachment) {
    if (!attachment || attachment.type !== "photo" || !attachment.url) return;
    if (api && api._imgUpload) {
        api._imgUpload(attachment.url).then(function (url) {
            if (url) attachment.imgUrl = url;
        }).catch(function () { });
    }
}

function parseDelta(defaultFuncs, api, ctx, globalCallback, v) {
    if (v.delta.class == "NewMessage") {
        if (ctx.globalOptions.pageID && ctx.globalOptions.pageID != v.queue) return;

        (function resolveAttachmentUrl(i) {
            if (i == (v.delta.attachments || []).length) {
                var fmtMsg;
                try {
                    fmtMsg = utils.formatDeltaMessage(v);
                    var otherUserFbId = v.delta.messageMetadata.threadKey.otherUserFbId;
                    var threadFbId = v.delta.messageMetadata.threadKey.threadFbId;
                    fmtMsg.isSingleUser = !!otherUserFbId && !threadFbId;
                    fmtMsg.isGroup = !!threadFbId;
                    if (!ctx.threadTypes) ctx.threadTypes = {};
                    ctx.threadTypes[fmtMsg.threadID] = fmtMsg.isSingleUser ? 'dm' : 'group';
                    if (fmtMsg.attachments && Array.isArray(fmtMsg.attachments)) {
                        fmtMsg.attachments.forEach(function (att) { attachImageUrlToAttachment(api, att); });
                    }
                } catch (err) {
                    return globalCallback({ error: "Problem parsing message object.", detail: err, res: v, type: "parse_error" });
                }
                if (fmtMsg && ctx.globalOptions.autoMarkDelivery) {
                    markDelivery(ctx, api, fmtMsg.threadID, fmtMsg.messageID);
                }
                return !ctx.globalOptions.selfListen &&
                    (fmtMsg.senderID === ctx.i_userID || fmtMsg.senderID === ctx.userID) ?
                    undefined :
                    (function () { globalCallback(null, fmtMsg); })();
            } else {
                if (v.delta.attachments[i].mercury.attach_type == "photo") {
                    api.resolvePhotoUrl(v.delta.attachments[i].fbid, function (err, url) {
                        if (!err) v.delta.attachments[i].mercury.metadata.url = url;
                        return resolveAttachmentUrl(i + 1);
                    });
                } else {
                    return resolveAttachmentUrl(i + 1);
                }
            }
        })(0);
    }

    if (v.delta.class == "ClientPayload") {
        var clientPayload = utils.decodeClientPayload(v.delta.payload);
        if (clientPayload && clientPayload.deltas) {
            for (var i in clientPayload.deltas) {
                var delta = clientPayload.deltas[i];
                if (delta.deltaMessageReaction && !!ctx.globalOptions.listenEvents) {
                    (function () {
                        globalCallback(null, {
                            type: "message_reaction",
                            threadID: (delta.deltaMessageReaction.threadKey.threadFbId ? delta.deltaMessageReaction.threadKey.threadFbId : delta.deltaMessageReaction.threadKey.otherUserFbId).toString(),
                            messageID: delta.deltaMessageReaction.messageId,
                            reaction: delta.deltaMessageReaction.reaction,
                            senderID: delta.deltaMessageReaction.senderId.toString(),
                            userID: delta.deltaMessageReaction.userId.toString()
                        });
                    })();
                } else if (delta.deltaRecallMessageData && !!ctx.globalOptions.listenEvents) {
                    (function () {
                        globalCallback(null, {
                            type: "message_unsend",
                            threadID: (delta.deltaRecallMessageData.threadKey.threadFbId ? delta.deltaRecallMessageData.threadKey.threadFbId : delta.deltaRecallMessageData.threadKey.otherUserFbId).toString(),
                            messageID: delta.deltaRecallMessageData.messageID,
                            senderID: delta.deltaRecallMessageData.senderID.toString(),
                            deletionTimestamp: delta.deltaRecallMessageData.deletionTimestamp,
                            timestamp: delta.deltaRecallMessageData.timestamp
                        });
                    })();
                } else if (delta.deltaMessageReply) {
                    var mdata = delta.deltaMessageReply.message === undefined ? [] :
                        delta.deltaMessageReply.message.data === undefined ? [] :
                            delta.deltaMessageReply.message.data.prng === undefined ? [] :
                                JSON.parse(delta.deltaMessageReply.message.data.prng);
                    var m_id = mdata.map(function (u) { return u.i; });
                    var m_offset = mdata.map(function (u) { return u.o; });
                    var m_length = mdata.map(function (u) { return u.l; });
                    var m_type = mdata.map(function (u) { return u.t || "p"; });
                    var mentions = {};
                    var mentionTypes = {};
                    var hasMentionEveryone = false;
                    var hasMentionHere = false;
                    for (var i = 0; i < m_id.length; i++) {
                        mentions[m_id[i]] = (delta.deltaMessageReply.message.body || "").substring(m_offset[i], m_offset[i] + m_length[i]);
                        mentionTypes[m_id[i]] = m_type[i];
                        if (m_type[i] === "t") hasMentionEveryone = true;
                        if (m_type[i] === "a") hasMentionHere = true;
                    }

                    var callbackToReturn = {
                        type: "message_reply",
                        threadID: (delta.deltaMessageReply.message.messageMetadata.threadKey.threadFbId ? delta.deltaMessageReply.message.messageMetadata.threadKey.threadFbId : delta.deltaMessageReply.message.messageMetadata.threadKey.otherUserFbId).toString(),
                        messageID: delta.deltaMessageReply.message.messageMetadata.messageId,
                        senderID: delta.deltaMessageReply.message.messageMetadata.actorFbId.toString(),
                        attachments: (delta.deltaMessageReply.message.attachments || []).map(function (att) {
                            try {
                                if (att && att.mercuryJSON) {
                                    var mercury = JSON.parse(att.mercuryJSON);
                                    Object.assign(att, mercury);
                                }
                            } catch (_) {}
                            return att;
                        }).map(function (att) {
                            var x;
                            try { x = utils._formatAttachment(att); }
                            catch (ex) { x = att; x.error = ex; x.type = "unknown"; }
                            return x;
                        }),
                        args: (delta.deltaMessageReply.message.body || "").trim().split(/\s+/),
                        body: (delta.deltaMessageReply.message.body || ""),
                        isGroup: !!delta.deltaMessageReply.message.messageMetadata.threadKey.threadFbId,
                        mentions: mentions,
                        mentionTypes: mentionTypes,
                        mentionedIDs: m_id.map(String),         // ["userId1", "userId2", ...]
                        hasMentionEveryone: hasMentionEveryone,
                        hasMentionHere: hasMentionHere,
                        timestamp: delta.deltaMessageReply.message.messageMetadata.timestamp,
                        participantIDs: (delta.deltaMessageReply.message.messageMetadata.cid.canonicalParticipantFbids || delta.deltaMessageReply.message.participants || []).map(function (e) { return e.toString(); })
                    };

                    if (callbackToReturn.attachments && Array.isArray(callbackToReturn.attachments)) {
                        callbackToReturn.attachments.forEach(function (att) { attachImageUrlToAttachment(api, att); });
                    }

                    if (delta.deltaMessageReply.repliedToMessage) {
                        mdata = delta.deltaMessageReply.repliedToMessage === undefined ? [] :
                            delta.deltaMessageReply.repliedToMessage.data === undefined ? [] :
                                delta.deltaMessageReply.repliedToMessage.data.prng === undefined ? [] :
                                    JSON.parse(delta.deltaMessageReply.repliedToMessage.data.prng);
                        m_id = mdata.map(function (u) { return u.i; });
                        m_offset = mdata.map(function (u) { return u.o; });
                        m_length = mdata.map(function (u) { return u.l; });
                        var rm_type = mdata.map(function (u) { return u.t || "p"; });
                        var rmentions = {};
                        var rmentionTypes = {};
                        for (var i = 0; i < m_id.length; i++) {
                            rmentions[m_id[i]] = (delta.deltaMessageReply.repliedToMessage.body || "").substring(m_offset[i], m_offset[i] + m_length[i]);
                            rmentionTypes[m_id[i]] = rm_type[i];
                        }

                        callbackToReturn.messageReply = {
                            threadID: (delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.threadFbId ? delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.threadFbId : delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.otherUserFbId).toString(),
                            messageID: delta.deltaMessageReply.repliedToMessage.messageMetadata.messageId,
                            senderID: delta.deltaMessageReply.repliedToMessage.messageMetadata.actorFbId.toString(),
                            attachments: (delta.deltaMessageReply.repliedToMessage.attachments || []).map(function (att) {
                                try {
                                    if (att && att.mercuryJSON) {
                                        var mercury = JSON.parse(att.mercuryJSON);
                                        Object.assign(att, mercury);
                                    }
                                } catch (_) {}
                                return att;
                            }).map(function (att) {
                                var x;
                                try { x = utils._formatAttachment(att); }
                                catch (ex) { x = att; x.error = ex; x.type = "unknown"; }
                                attachImageUrlToAttachment(api, x);
                                return x;
                            }),
                            args: (delta.deltaMessageReply.repliedToMessage.body || "").trim().split(/\s+/),
                            body: delta.deltaMessageReply.repliedToMessage.body || "",
                            isGroup: !!delta.deltaMessageReply.repliedToMessage.messageMetadata.threadKey.threadFbId,
                            mentions: rmentions,
                            mentionTypes: rmentionTypes, // NEW: mention types for replied-to message
                            timestamp: delta.deltaMessageReply.repliedToMessage.messageMetadata.timestamp
                        };
                    } else if (delta.deltaMessageReply.replyToMessageId) {
                        return defaultFuncs
                            .post("https://www.facebook.com/api/graphqlbatch/", ctx.jar, {
                                "av": ctx.globalOptions.pageID,
                                "queries": JSON.stringify({
                                    "o0": {
                                        "doc_id": "2848441488556444",
                                        "query_params": {
                                            "thread_and_message_id": {
                                                "thread_id": callbackToReturn.threadID,
                                                "message_id": delta.deltaMessageReply.replyToMessageId.id,
                                            }
                                        }
                                    }
                                })
                            })
                            .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
                            .then(function (resData) {
                                if (resData[resData.length - 1].error_results > 0) throw resData[0].o0.errors;
                                if (resData[resData.length - 1].successful_results === 0) throw { error: "forcedFetch: there was no successful_results", res: resData };
                                var fetchData = resData[0].o0.data.message;
                                var mobj = {};
                                for (var n in fetchData.message.ranges) mobj[fetchData.message.ranges[n].entity.id] = (fetchData.message.text || "").substr(fetchData.message.ranges[n].offset, fetchData.message.ranges[n].length);
                                callbackToReturn.messageReply = {
                                    threadID: callbackToReturn.threadID,
                                    messageID: fetchData.message_id,
                                    senderID: fetchData.message_sender.id.toString(),
                                    attachments: (fetchData.message.blob_attachment || []).map(function (att) {
                                        var x;
                                        try { x = utils._formatAttachment({ blob_attachment: att }); }
                                        catch (ex) { x = att; x.error = ex; x.type = "unknown"; }
                                        attachImageUrlToAttachment(api, x);
                                        return x;
                                    }),
                                    args: (fetchData.message.text || "").trim().split(/\s+/) || [],
                                    body: fetchData.message.text || "",
                                    isGroup: callbackToReturn.isGroup,
                                    mentions: mobj,
                                    timestamp: parseInt(fetchData.timestamp_precise)
                                };
                            })
                            .catch(function (err) { log.error("forcedFetch", err); })
                            .finally(function () {
                                if (ctx.globalOptions.autoMarkDelivery) markDelivery(ctx, api, callbackToReturn.threadID, callbackToReturn.messageID);
                                !ctx.globalOptions.selfListen && callbackToReturn.senderID === ctx.userID ? undefined : (function () { globalCallback(null, callbackToReturn); })();
                            });
                    } else {
                        callbackToReturn.delta = delta;
                    }

                    if (ctx.globalOptions.autoMarkDelivery) markDelivery(ctx, api, callbackToReturn.threadID, callbackToReturn.messageID);
                    return !ctx.globalOptions.selfListen && callbackToReturn.senderID === ctx.userID ? undefined : (function () { globalCallback(null, callbackToReturn); })();
                }
            }
            return;
        }
    }

    if (v.delta.class !== "NewMessage" && !ctx.globalOptions.listenEvents) return;

    switch (v.delta.class) {
        case "JoinableMode": {
            var fmtMsg;
            try { fmtMsg = utils.formatDeltaEvent(v.delta); }
            catch (err) {
                return globalCallback({ error: "Problem parsing message object.", detail: err, res: v.delta, type: "parse_error" });
            }
            return globalCallback(null, fmtMsg);
        }
        case "AdminTextMessage": {
            switch (v.delta.type) {
                case 'confirm_friend_request':
                case 'shared_album_delete':
                case 'shared_album_addition':
                case 'pin_messages_v2':
                case 'unpin_messages_v2':
                case "change_thread_theme":
                case "change_thread_nickname":
                case "change_thread_icon":
                case "change_thread_quick_reaction":
                case "change_thread_admins":
                case "group_poll":
                case "joinable_group_link_mode_change":
                case "magic_words":
                case "change_thread_approval_mode":
                case "messenger_call_log":
                case "participant_joined_group_call": {
                    var fmtMsg;
                    try { fmtMsg = utils.formatDeltaEvent(v.delta); }
                    catch (err) {
                        return globalCallback({ error: "Problem parsing message object.", detail: err, res: v.delta, type: "parse_error" });
                    }
                    return (function () { globalCallback(null, fmtMsg); })();
                }
                default: return;
            }
        }
        case "ForcedFetch": {
            if (!v.delta.threadKey) return;
            var mid = v.delta.messageId;
            var tid = v.delta.threadKey.threadFbId;
            if (mid && tid) {
                var fetchForm = {
                    "av": ctx.globalOptions.pageID,
                    "queries": JSON.stringify({
                        "o0": {
                            "doc_id": "2848441488556444",
                            "query_params": {
                                "thread_and_message_id": {
                                    "thread_id": tid.toString(),
                                    "message_id": mid
                                }
                            }
                        }
                    })
                };
                defaultFuncs
                    .post("https://www.facebook.com/api/graphqlbatch/", ctx.jar, fetchForm)
                    .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
                    .then(function (resData) {
                        if (resData[resData.length - 1].error_results > 0) throw resData[0].o0.errors;
                        if (resData[resData.length - 1].successful_results === 0) throw { error: "forcedFetch: there was no successful_results", res: resData };
                        var fetchData = resData[0].o0.data.message;
                        if (utils.getType(fetchData) == "Object") {
                            switch (fetchData.__typename) {
                                case "ThreadImageMessage":
                                    (!ctx.globalOptions.selfListen && fetchData.message_sender.id.toString() === ctx.userID) ||
                                        !ctx.loggedIn ? undefined : (function () {
                                            globalCallback(null, {
                                                type: "change_thread_image",
                                                threadID: utils.formatID(tid.toString()),
                                                snippet: fetchData.snippet,
                                                timestamp: fetchData.timestamp_precise,
                                                author: fetchData.message_sender.id,
                                                image: {
                                                    attachmentID: fetchData.image_with_metadata && fetchData.image_with_metadata.legacy_attachment_id,
                                                    width: fetchData.image_with_metadata && fetchData.image_with_metadata.original_dimensions.x,
                                                    height: fetchData.image_with_metadata && fetchData.image_with_metadata.original_dimensions.y,
                                                    url: fetchData.image_with_metadata && fetchData.image_with_metadata.preview.uri
                                                }
                                            });
                                        })();
                                    break;
                                case "UserMessage":
                                    globalCallback(null, {
                                        type: "message",
                                        senderID: utils.formatID(fetchData.message_sender.id),
                                        body: fetchData.message.text || "",
                                        threadID: utils.formatID(tid.toString()),
                                        messageID: fetchData.message_id,
                                        attachments: [{
                                            type: "share",
                                            ID: fetchData.extensible_attachment.legacy_attachment_id,
                                            url: fetchData.extensible_attachment.story_attachment.url,
                                            title: fetchData.extensible_attachment.story_attachment.title_with_entities.text,
                                            description: fetchData.extensible_attachment.story_attachment.description.text,
                                            source: fetchData.extensible_attachment.story_attachment.source,
                                            image: ((fetchData.extensible_attachment.story_attachment.media || {}).image || {}).uri,
                                            width: ((fetchData.extensible_attachment.story_attachment.media || {}).image || {}).width,
                                            height: ((fetchData.extensible_attachment.story_attachment.media || {}).image || {}).height,
                                            playable: (fetchData.extensible_attachment.story_attachment.media || {}).is_playable || false,
                                            duration: (fetchData.extensible_attachment.story_attachment.media || {}).playable_duration_in_ms || 0,
                                            subattachments: fetchData.extensible_attachment.subattachments,
                                            properties: fetchData.extensible_attachment.story_attachment.properties,
                                        }],
                                        mentions: {},
                                        timestamp: parseInt(fetchData.timestamp_precise),
                                        isGroup: (fetchData.message_sender.id != tid.toString())
                                    });
                                    break;
                            }
                        } else log.error("forcedFetch", fetchData);
                    })
                    .catch(function (err) { log.error("forcedFetch", err); });
            }
            break;
        }
        case "ThreadName":
        case "ParticipantsAddedToGroupThread":
        case "ParticipantLeftGroupThread": {
            var formattedEvent;
            try { formattedEvent = utils.formatDeltaEvent(v.delta); }
            catch (err) {
                return globalCallback({ error: "Problem parsing message object.", detail: err, res: v.delta, type: "parse_error" });
            }
            return (!ctx.globalOptions.selfListen && formattedEvent.author.toString() === ctx.userID) || !ctx.loggedIn ? undefined : (function () { globalCallback(null, formattedEvent); })();
        }
    }
}

function markDelivery(ctx, api, threadID, messageID) {
    if (threadID && messageID) {
        api.markAsDelivered(threadID, messageID, function (err) {
            if (err) log.error("markAsDelivered", err);
            else if (ctx.globalOptions.autoMarkRead) {
                api.markAsRead(threadID, function (err) {
                    if (err) log.error("markAsDelivered", err);
                });
            }
        });
    }
}

module.exports = function (defaultFuncs, api, ctx) {
    var globalCallback = identity;

    // The fb_dtsg loaded during login is fresh by definition — start its age
    // clock now so the session keeper doesn't immediately page-load for a new
    // one on the first tick.
    if (ctx.fb_dtsg && !ctx._fbDtsgAt) ctx._fbDtsgAt = Date.now();

    refreshSessionAndReconnect = function refreshSessionAndReconnect() {
        // Single-flight: the heartbeat, the proactive 3h refresh, reconnect
        // drops and the host watchdog can all land here near-simultaneously.
        // Running several refreshes at once means several parallel
        // getSeqID -> listenMqtt chains and therefore several sockets; a real
        // browser never has more than one chat socket, and the extra sessions
        // trip Facebook's "new login" detection. Coalesce them.
        if (ctx._refreshing) return;
        ctx._refreshing = true;
        printSessionRefreshing();
        utils.get("https://www.messenger.com/", ctx.jar, null, ctx.globalOptions, ctx)
            .then(utils.saveCookies(ctx.jar))
            // A failed token refresh must not block the appstate persist or the
            // reconnect itself — only the session GET failing is fatal here.
            .then(function() {
                return refreshDtsgIfStale(ctx, api, "listenMqtt").catch(function (e) {
                    printReconnectError("fb_dtsg refresh failed", formatReconnectErr(e));
                });
            })
            .then(function() { persistAppStateIfConfigured(ctx, api, "listenMqtt"); })
            .catch(function(err) {
                printReconnectError("Session refresh failed before reconnect", formatReconnectErr(err));
            })
            .finally(function() {
                ctx._refreshing = false;
                // Don't resurrect a listener that was stopped while the
                // refresh was in flight.
                if (ctx._listening === false) return;
                getSeqID();
            });
    };

    getSeqID = function getSeqID(retryCount) {
        if (typeof retryCount !== 'number') retryCount = 0;
        var myChain = 0;
        // Single-flight: several paths (initial listen, watchdog, a reconnect
        // storm) can ask for a fresh sequence id at once. Overlapping requests
        // each open a new socket, which looks exactly like a logout. Only one
        // top-level getSeqID may run per context.
        if (retryCount === 0) {
            // Never create a socket for a listener that was deliberately
            // stopped. The factory sets ctx._listening = true *before* the
            // initial getSeqID call, so the first listen is unaffected.
            if (ctx._listening === false) return Promise.resolve();
            if (ctx._seqIdRunning) return Promise.resolve();
            ctx._seqIdRunning = true;
            // Chain token: while this chain waits between retries it has
            // released the flag, so a newer chain (e.g. from the heartbeat)
            // can take over. When this stale chain finally settles, its
            // reset below must not clear the newer chain's flag — that
            // would let a third chain start in parallel with it.
            ctx._seqIdChain = (ctx._seqIdChain || 0) + 1;
            myChain = ctx._seqIdChain;
        }
        const MAX_RETRIES = 5;
        const RETRY_DELAY = 3000;
        ctx.t_mqttCalled = false;

        // Retries re-enter through here instead of recursing while holding
        // the single-flight flag: the flag is released when a retry is
        // scheduled (see .catch) and re-acquired here when the retry actually
        // fires — unless another chain took over meanwhile, in which case
        // this stale retry chain quietly ends instead of opening a second
        // socket in parallel.
        var reenterRetry = function () {
            if (ctx._listening === false) return;
            if (ctx._seqIdRunning) return;
            ctx._seqIdRunning = true;
            return getSeqID(retryCount + 1);
        };

        const promise = defaultFuncs
            .post("https://www.facebook.com/api/graphqlbatch/", ctx.jar, form)
            .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
            .then(function (resData) {
                if (utils.getType(resData) != "Array") throw { error: "Not logged in", res: resData };
                if (resData && resData[resData.length - 1].error_results > 0) throw resData[0].o0.errors;
                if (resData[resData.length - 1].successful_results === 0) throw { error: "getSeqId: there was no successful_results", res: resData };
                if (resData[0].o0.data.viewer.message_threads.sync_sequence_id) {
                    ctx.lastSeqId = resData[0].o0.data.viewer.message_threads.sync_sequence_id;
                    // NOTE: ctx.syncToken is deliberately preserved here so a
                    // reconnect can try /messenger_sync_get_diffs first and
                    // replay deltas missed while the socket was down. That
                    // resume is best-effort: Facebook silently ignores it when
                    // the old queue no longer exists, so the connect handler
                    // falls back to create_queue on the same socket after 15s
                    // (and clears the token). Retrying the ignored get_diffs
                    // through full reconnects produced an endless 30s
                    // reconnect loop — repeated chat sockets look like new
                    // logins to Facebook (logout/lock).
                    // The session is proven valid (the GraphQL call succeeded and
                    // returned a sequence id), so clear any "logged out" flag set
                    // by an earlier transient auth error. Without this the session
                    // keeper, the 3h refresh and the heartbeat would stay skipping
                    // forever and the bot would look permanently logged out until
                    // a full process restart.
                    if (ctx.loggedIn === false) {
                        ctx.loggedIn = true;
                        log.info("getSeqId", "session re-validated — ctx.loggedIn restored to true.");
                    }
                    // A valid session resets the reconnect backoff so a later,
                    // unrelated drop starts from the fast path again.
                    ctx._reconnectDelay = undefined;
                    listenMqtt(defaultFuncs, api, ctx, globalCallback);
                } else throw { error: "getSeqId: no sync_sequence_id found.", res: resData };
            })
            .catch(function (err) {
                printReconnectError("getSeqId failed", formatReconnectErr(err));
                const detail = err && err.detail && err.detail.message ? ` | detail=${err.detail.message}` : "";
                const msg = (err && err.error || err && err.message || String(err || "")) + detail;

                // Check if it's an authentication error versus a transient network error
                const isAuthError = /Not logged in|blocked the login|401|403|checkpoint/i.test(msg);

                // Auth errors are terminal and must be checked FIRST: with
                // autoReconnect on (the default), the persistent-retry branch
                // below used to swallow them forever — a dead/checkpointed
                // session retried indefinitely, globalCallback(err) never
                // fired, and the host's auth-error restart path never ran.
                if (isAuthError) {
                    ctx.loggedIn = false;
                    ctx._seqIdRunning = false;
                    return globalCallback(err);
                }

                if (retryCount < MAX_RETRIES) {
                    const delayMs = RETRY_DELAY * (retryCount + 1);
                    printRetrying(retryCount + 1, MAX_RETRIES, delayMs, msg);
                    // Release the single-flight flag while this retry waits;
                    // reenterRetry re-acquires it when the retry fires.
                    ctx._seqIdRunning = false;

                    return new Promise((resolve) => setTimeout(resolve, delayMs))
                        .then(function () {
                            if (ctx.loggedIn) {
                                printSessionRefreshing();
                                return forceRefreshDtsg(ctx, api, "getSeqId");
                            }
                        })
                        .catch(function (refreshErr) {
                            printReconnectError("Session refresh failed", formatReconnectErr(refreshErr));
                        })
                        .then(reenterRetry);
                }

                if (ctx.globalOptions.autoReconnect) {
                    const delayMs = Math.min(30000 * Math.pow(2, Math.min(retryCount - MAX_RETRIES, 5)), 120000);
                    printPersistentRetry(delayMs);
                    ctx._seqIdRunning = false;

                    return new Promise((resolve) => setTimeout(resolve, delayMs))
                        .then(function () {
                            printSessionRefreshing();
                            return forceRefreshDtsg(ctx, api, "getSeqId-persistent");
                        })
                        .catch(function (refreshErr) {
                            printReconnectError("Session refresh during persistent reconnect failed", formatReconnectErr(refreshErr));
                        })
                        .then(reenterRetry);
                }

                ctx._seqIdRunning = false;
                return globalCallback(err);
            });

        if (retryCount === 0) {
            promise.then(
                function () { if (ctx._seqIdChain === myChain) ctx._seqIdRunning = false; },
                function () { if (ctx._seqIdChain === myChain) ctx._seqIdRunning = false; }
            );
        }
        return promise;
    };

    function startSessionKeeper() {
        if (ctx.sessionKeeperInterval) return;
        ctx.sessionKeeperInterval = setInterval(function () {
            if (!ctx.loggedIn) return;
            log.info("sessionKeeper", "Refreshing session to keep cookies and fb_dtsg fresh...");
            utils.get("https://www.messenger.com/", ctx.jar, null, ctx.globalOptions, ctx)
                .then(utils.saveCookies(ctx.jar))
                .then(function () {
                    return refreshDtsgIfStale(ctx, api, "sessionKeeper").catch(function (e) {
                        log.warn("sessionKeeper", "fb_dtsg refresh failed: " + (e && e.message ? e.message : e));
                    });
                })
                .then(function () { persistAppStateIfConfigured(ctx, api, "sessionKeeper"); })
                .catch(function(err) {
                    log.warn("sessionKeeper", "Background session refresh failed: " + (err.message || err));
                });
        }, 5400000); // 1.5 hours (90 minutes) is much safer and less spammy than 10 minutes
    }

    return function (callback) {
        class MessageEmitter extends EventEmitter {
            stopListening(callback) {
                callback = callback || (function () { });
                ctx._listening = false;
                globalCallback = identity;
                if (ctx.sessionKeeperInterval) {
                    clearInterval(ctx.sessionKeeperInterval);
                    ctx.sessionKeeperInterval = undefined;
                }
                if (ctx.connectionRefreshTimeout) {
                    clearTimeout(ctx.connectionRefreshTimeout);
                    ctx.connectionRefreshTimeout = undefined;
                }
                if (ctx.heartbeatInterval) {
                    clearInterval(ctx.heartbeatInterval);
                    ctx.heartbeatInterval = undefined;
                }
                if (ctx._reconnectTimer) {
                    clearTimeout(ctx._reconnectTimer);
                    ctx._reconnectTimer = undefined;
                }
                if (ctx._tmsTimeout) {
                    clearTimeout(ctx._tmsTimeout);
                    ctx._tmsTimeout = undefined;
                }
                // Final teardown: disconnect the E2EE bridge too (it has its
                // own connection, independent of the MQTT socket).
                if (ctx._e2eeBridge && typeof ctx._e2eeBridge.disconnect === "function") {
                    try {
                        var discP = ctx._e2eeBridge.disconnect();
                        if (discP && typeof discP.catch === "function") discP.catch(function () { });
                    } catch (_) { }
                }
                if (ctx.mqttClient) {
                    var client = ctx.mqttClient;
                    try {
                        client.unsubscribe("/webrtc");
                        client.unsubscribe("/rtc_multi");
                        client.unsubscribe("/onevc");
                        client.publish("/browser_close", "{}");
                    } catch (_) { }
                    // Detach listeners before ending so the client's own
                    // 'close' handler can't schedule a reconnect after we've
                    // deliberately stopped listening.
                    try { client.removeAllListeners(); } catch (_) { }
                    // Same crash guard as detachAndEnd: the dying client can
                    // still emit a late 'error' after its listeners are gone.
                    try { client.on('error', function () { }); } catch (_) { }
                    ctx.mqttClient = undefined;
                    if (global.mqttClient === client) global.mqttClient = undefined;
                    client.end(false, function (...data) { callback(data); });
                } else {
                    callback([]);
                }
            }

            async stopListeningAsync() {
                return new Promise(function (resolve) {
                    this.stopListening(resolve);
                }.bind(this));
            }
        }

        var msgEmitter = new MessageEmitter();
        globalCallback = (callback || function (error, message) {
            if (error) return msgEmitter.emit("error", error);
            msgEmitter.emit("message", message);
        });

        // Sync state is only reset on the very first listen of this ctx.
        // Clearing syncToken/lastSeqId on every factory call (reconnect,
        // watchdog restart) destroyed the resume state and forced a fresh
        // create_queue, silently losing deltas from the disconnect window.
        if (!ctx._syncStateInitialized) {
            ctx._syncStateInitialized = true;
            ctx.lastSeqId = null;
            ctx.syncToken = undefined;
        }
        ctx.t_mqttCalled = false;
        ctx._seqIdRunning = false;

        form = {
            "av": ctx.globalOptions.pageID,
            "queries": JSON.stringify({
                "o0": {
                    "doc_id": "3336396659757871",
                    "query_params": {
                        "limit": 1,
                        "before": null,
                        "tags": ["INBOX"],
                        "includeDeliveryReceipts": false,
                        "includeSeqID": true
                    }
                }
            })
        };

        ctx._listening = true;
        if (!ctx.firstListen || !ctx.lastSeqId) {
            getSeqID(defaultFuncs, api, ctx, globalCallback);
        } else {
            listenMqtt(defaultFuncs, api, ctx, globalCallback);
        }

        startSessionKeeper();

        // Proactive 3-hour connection refresh timer
        if (ctx.connectionRefreshTimeout) clearTimeout(ctx.connectionRefreshTimeout);
        ctx.connectionRefreshTimeout = setTimeout(function refreshConnection() {
            // Reschedule FIRST: if this cycle is skipped (e.g. ctx.loggedIn
            // is false at this one moment due to a transient auth-classified
            // error), the 3h chain must survive — returning without
            // rescheduling used to kill it for the rest of the process.
            ctx.connectionRefreshTimeout = setTimeout(refreshConnection, 3 * 60 * 60 * 1000);
            if (!ctx.loggedIn || ctx._listening === false) return;
            printConnectionDropped("proactive 3h refresh");
            if (ctx._reconnectTimer) { clearTimeout(ctx._reconnectTimer); ctx._reconnectTimer = undefined; }
            detachAndEnd(ctx, true);
            refreshSessionAndReconnect();
        }, 3 * 60 * 60 * 1000);

        // Heartbeat monitor (checks every 60s). MQTT keepalive is 30s, so a
        // healthy socket sees inbound traffic (at minimum PINGRESP) far more
        // often than every 120s — 120s of total silence means a half-open
        // connection (NAT/firewall idle drop), the classic long-listen
        // killer. The old 45-minute threshold left that invisible for up to
        // ~50 minutes. ctx.lastMqttActivity is NOT reset here before
        // reconnecting; it is reset when the new socket actually reaches
        // 'connect', so a failed reconnect is re-detected on the next tick
        // instead of a full window later.
        ctx.lastMqttActivity = Date.now();
        if (ctx.heartbeatInterval) clearInterval(ctx.heartbeatInterval);
        ctx.heartbeatInterval = setInterval(function () {
            if (!ctx.loggedIn || ctx._listening === false) return;
            var now = Date.now();
            var idleTime = now - (ctx.lastMqttActivity || now);
            if (idleTime > 120 * 1000) { // 120 seconds of complete silence
                printConnectionDropped("silent, no activity for 2m");
                if (ctx._reconnectTimer) { clearTimeout(ctx._reconnectTimer); ctx._reconnectTimer = undefined; }
                detachAndEnd(ctx, true);
                refreshSessionAndReconnect();
            }
        }, 60 * 1000);

        api.stopListening = msgEmitter.stopListening.bind(msgEmitter);
        api.stopListeningAsync = msgEmitter.stopListeningAsync.bind(msgEmitter);
        return msgEmitter;
    };
};
