"use strict";

const utils = require('../utils');
const log = require('npmlog');
const { globalAntiSuspension } = require('../extra/antiSuspension');
const avatarEffect = require('../avatarEffect');

// Sender avatar URL cache for avatar-effect sends: getUserInfo is a network
// round trip on every effect message otherwise.
const avatarUrlCache = new Map();

// Message options the MQTT/Lightspeed send path actually understands. Anything
// else throws, so this list is deliberately narrow: a property that isn't
// implemented here would be silently dropped, which is worse than an error.
//
// Effects are the one exception to the naming: `textEffect` (alias/name or
// numeric id) and `power_up_style` (raw enum id) are both accepted because
// callers use one or the other. Every other alias (`text_effect`,
// `text_effect_id`, `effect`, `effectID`, `effectName`, `powerupStyle`, …) was
// accepted-but-ignored and has been removed.
const allowedProperties = {
    attachment: true,
    sticker: true,
    emoji: true,
    emojiSize: true,
    body: true,
    mentions: true,
    location: true,
    replyToMessage: true,
    replyTo: true,
    forwardAttachmentIds: true,
    textEffect: true,
    power_up_style: true,
};

// Effect options that map to the single Lightspeed `power_up_style` field.
const EFFECT_KEYS = ["textEffect", "power_up_style"];

// Returns the raw effect value the caller supplied, if any. Centralised so the
// MQTT payload builder and the "is this an effect send?" guard agree on which
// properties count.
function pickEffect(msg) {
    if (!msg) return undefined;
    for (var i = 0; i < EFFECT_KEYS.length; i++) {
        var v = msg[EFFECT_KEYS[i]];
        if (v !== undefined && v !== null && v !== "") return v;
    }
    return undefined;
}

const EMOJI_SIZES = { small: 1, medium: 2, large: 3 };

// Effects are carried by the single `power_up_style` task field, whose value
// is a `MessagePowerUp` enum id. Facebook's Lightspeed payload has no
// `text_effect_id` field at all — a field by that name is silently ignored
// server-side, which is why effects used to arrive as plain text. Ids below
// mirror the enum in the Messenger web bundle (LOVE=1, GIFT_WRAP=2,
// CELEBRATION=3, FIRE=4, HALLOWEEN=5, NOM_NOM_DASH=6, NEW_YEARS=7,
// VALENTINES_DAY=8, ANTI_VALENTINES=9, AVATAR_LOVE=1000 … AVATAR_CRY=1003).
const TEXT_EFFECTS = {
    hearts: "1",
    heart: "1",
    love: "1",
    gift: "2",
    present: "2",
    box: "2",
    giftbox: "2",
    confetti: "3",
    party: "3",
    celebrate: "3",
    celebration: "3",
    fire: "4",
    flame: "4",
    hot: "4",
    halloween: "5",
    nomnom: "6",
    nom_nom: "6",
    nom_nom_dash: "6",
    newyear: "7",
    newyears: "7",
    new_years: "7",
    valentine: "8",
    valentines: "8",
    valentines_day: "8",
    antivalentines: "9",
    anti_valentines: "9",
};

// Avatar effects render the sender's avatar with an emotion; they share the
// `power_up_style` field and the same id space as the enum above.
const AVATAR_EFFECTS = {
    avatar_love: "1000",
    avatar_angry: "1001",
    avatar_anger: "1001",
    avatar_laugh: "1002",
    avatar_cry: "1003",
};

function toEmojiSize(size) {
    if (typeof size === "number" && !isNaN(size)) return Math.min(3, Math.max(1, size));
    if (typeof size === "string" && size in EMOJI_SIZES) return EMOJI_SIZES[size];
    return 1;
}

function resolveEffect(effect) {
    if (effect === null || effect === undefined) return null;
    const str = typeof effect === "number" ? String(effect) : String(effect).trim();
    if (!str) return null;
    const key = str.toLowerCase();
    // `power_up_style` is an int64 enum in the Lightspeed payload: the web
    // client serialises it as a JSON number (`LSIntEnum.ofNumber`) and
    // Messenger.TS assigns the numeric `Effect[...]` value. A quoted string
    // ("1000") is silently ignored server-side, which is why effects sent as
    // strings arrive as plain text.
    if (AVATAR_EFFECTS[key]) return { field: "power_up_style", value: Number(AVATAR_EFFECTS[key]) };
    if (TEXT_EFFECTS[key]) return { field: "power_up_style", value: Number(TEXT_EFFECTS[key]) };
    if (/^\d+$/.test(str)) return { field: "power_up_style", value: Number(str) };
    return null;
}

function hasLinks(text) {
    return /(https?:\/\/|www\.|t\.me\/|fb\.me\/|youtu\.be\/|facebook\.com\/|youtube\.com\/)/i.test(text);
}

function buildMentionData(msg, baseBody) {
    if (!Array.isArray(msg.mentions) || !msg.mentions.length) return null;
    var ids = [], offsets = [], lengths = [], types = [];
    var cursor = 0;
    for (var i = 0; i < msg.mentions.length; i++) {
        var mention = msg.mentions[i];
        var rawTag = String(mention.tag || "");
        var displayName = rawTag.replace(/^@+/, "");
        var start = Number.isInteger(mention.fromIndex) ? mention.fromIndex : cursor;
        var index = baseBody.indexOf(rawTag, start);
        var adjustment = 0;
        if (index === -1) {
            index = baseBody.indexOf(displayName, start);
        } else {
            adjustment = rawTag.length - displayName.length;
        }
        if (index < 0) { index = 0; adjustment = 0; }
        var offset = index + adjustment;
        ids.push(String(mention.id || 0));
        offsets.push(offset);
        lengths.push(displayName.length);
        types.push("p");
        cursor = offset + displayName.length;
    }
    return {
        mention_ids: ids.join(","),
        mention_offsets: offsets.join(","),
        mention_lengths: lengths.join(","),
        mention_types: types.join(",")
    };
}

function extractIdsFromPayload(payload) {
    var messageID = null, threadID = null;
    function walk(node) {
        if (!Array.isArray(node)) return;
        if (node[0] === 5 && (node[1] === "replaceOptimsiticMessage" || node[1] === "replaceOptimisticMessage")) {
            messageID = String(node[3]);
        }
        if (node[0] === 5 && node[1] === "writeCTAIdToThreadsTable") {
            var candidate = node[2];
            if (Array.isArray(candidate) && candidate[0] === 19) threadID = String(candidate[1]);
        }
        for (var i = 0; i < node.length; i++) walk(node[i]);
    }
    try { walk(payload && payload.step); } catch (_) { }
    return { threadID: threadID, messageID: messageID };
}

function findLsFailure(payload) {
    var failure = null;
    function walk(node) {
        if (!Array.isArray(node) || failure) return;
        if (node[0] === 5 && node[1] === "markOptimisticMessageFailed") {
            failure = String(node[3] || "Couldn't send.");
            return;
        }
        for (var i = 0; i < node.length; i++) walk(node[i]);
    }
    try { walk(payload && payload.step); } catch (_) { }
    return failure;
}

function publishLsRequestWithAck(mqttClient, content, requestId, ackWindow, fallbackThreadID) {
    // The broker delivers /ls_resp on a separate stream and there is no
    // guarantee it carries our request_id, so treat a successful publish as
    // the send confirmation — but if the matching ack *does* arrive and carries
    // a `markOptimisticMessageFailed` step, the server rejected the send (e.g.
    // "Couldn't send.") and callers must see an error rather than a bogus
    // `{ messageID: null }`. A missing ack still resolves (sendMessage must not
    // fall back to the legacy HTTP path, which drops `power_up_style`).
    ackWindow = ackWindow || 2000;
    return new Promise(function (resolve, reject) {
        var settled = false;
        var ackTimer = null;
        var publishTimer = null;

        function cleanup() {
            if (ackTimer) clearTimeout(ackTimer);
            if (publishTimer) clearTimeout(publishTimer);
            mqttClient.removeListener('message', onMessage);
        }

        function fail(err) {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        }

        function finish(result) {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(result);
        }

        function onMessage(topic, message) {
            if (topic !== '/ls_resp') return;
            try {
                var data = JSON.parse(message.toString());
                if (String(data.request_id) !== String(requestId)) return;
                var payload = data.payload ? JSON.parse(data.payload) : {};
                var failure = findLsFailure(payload);
                if (failure) {
                    var err = new Error(failure);
                    err.lsFailure = true;
                    err.response = payload;
                    fail(err);
                    return;
                }
                var extracted = extractIdsFromPayload(payload);
                finish({
                    threadID: extracted.threadID || fallbackThreadID || null,
                    messageID: extracted.messageID
                });
            } catch (_) { }
        }

        mqttClient.on('message', onMessage);
        // mqtt.js only invokes the publish callback once the packet is
        // written/PUBACKed. On a half-dead socket (client being torn down by
        // the listener's reconnect logic, or a broker that never answers) the
        // callback can simply never fire — without this timer the send would
        // hang forever: no resolve, no reject, no HTTP fallback, and the ack
        // listener above would leak on the client.
        publishTimer = setTimeout(function () {
            fail(new Error("Timed out waiting for MQTT publish of /ls_req (request_id " + requestId + ")"));
        }, 10000);
        try {
            mqttClient.publish('/ls_req', JSON.stringify(content), { qos: 1 }, function (err) {
                if (publishTimer) { clearTimeout(publishTimer); publishTimer = null; }
                if (err) {
                    fail(err);
                    return;
                }
                if (settled) return;
                // Publish succeeded — the message is on the wire. Give the ack a
                // brief chance to arrive, then resolve with whatever we have.
                ackTimer = setTimeout(function () {
                    finish({ threadID: fallbackThreadID || null, messageID: null });
                }, ackWindow);
            });
        } catch (publishErr) {
            // A synchronous throw from publish() (e.g. ended client) must not
            // escape the promise executor with the ack listener still attached.
            fail(publishErr);
        }
    });
}

module.exports = function (defaultFuncs, api, ctx) {
    var uploadAttachmentFn = require('./uploadAttachment')(defaultFuncs, api, ctx);

    async function uploadAttachments(attachments) {
        if (!Array.isArray(attachments)) attachments = [attachments];
        return await uploadAttachmentFn(attachments);
    }

    async function sendViaMqtt(msg, threadID, replyToMessage) {
        var mqttClient = ctx.mqttClient || global.mqttClient;
        if (!mqttClient) throw new Error('MQTT client not available');

        var baseBody = msg.body != null ? String(msg.body) : "";
        // request_id must be unique per in-flight request: /ls_resp acks are
        // matched by id alone, so the old `100 + random(900)` range collided
        // constantly between concurrent sends (and with bumpMessage, which
        // uses that same range) — one send's ack could resolve another send
        // with the wrong messageID, or its failure ack reject an unrelated
        // send. Share the client-wide counter lsRequest.js uses instead.
        ctx._lsReqCounter = (ctx._lsReqCounter || 1000000) + 1;
        var requestId = ctx._lsReqCounter;
        var epoch = (BigInt(Date.now()) << 22n).toString();

        var payload0 = {
            thread_id: String(threadID),
            otid: utils.generateOfflineThreadingID(),
            source: 2097153,
            send_type: 1,
            sync_group: 1,
            mark_thread_read: 1,
            text: baseBody === "" ? null : baseBody,
            initiating_source: 0,
            skip_url_preview_gen: 0,
            text_has_links: hasLinks(baseBody) ? 1 : 0,
            multitab_env: 0,
            metadata_dataclass: JSON.stringify({ media_accessibility_metadata: { alt_text: null } })
        };

        var mentionData = buildMentionData(msg, baseBody);
        if (mentionData) payload0.mention_data = mentionData;

        if (msg.sticker) {
            payload0.send_type = 2;
            payload0.sticker_id = msg.sticker;
        }

        if (msg.emoji) {
            payload0.send_type = 1;
            payload0.text = msg.emoji;
            payload0.hot_emoji_size = toEmojiSize(msg.emojiSize);
        }

        if (msg.location && msg.location.latitude != null && msg.location.longitude != null) {
            payload0.send_type = 1;
            payload0.location_data = {
                coordinates: { latitude: msg.location.latitude, longitude: msg.location.longitude },
                is_current_location: Boolean(msg.location.current),
                is_live_location: Boolean(msg.location.live)
            };
        }

        var effectiveReplyTo = replyToMessage || msg.replyToMessage || msg.replyTo;
        if (effectiveReplyTo) {
            payload0.reply_metadata = {
                reply_source_id: effectiveReplyTo,
                reply_source_type: 1,
                reply_type: 0
            };
        }

        var resolvedEffect = resolveEffect(pickEffect(msg));
        if (resolvedEffect) {
            payload0[resolvedEffect.field] = resolvedEffect.value;
        }

        // Avatar effects need an animated image on the same message to render.
        // Build one from the sender's avatar and upload it unless the caller
        // supplied their own attachment. If the upload fails we still send the
        // message with power_up_style rather than dropping the whole send.
        var effectVal = avatarEffect.pickEffect(msg);
        if (avatarEffect.isAvatarEffect(effectVal) && !msg.attachment) {
            try {
                // The avatar is only needed by the fallback renderer, not when
                // the effect GIF ships with the bot.
                var avatarUrl = null;
                if (!avatarEffect.hasLocalEffect(effectVal) && ctx.userID) {
                    avatarUrl = avatarUrlCache.get(ctx.userID) || null;
                    if (!avatarUrl) {
                        try {
                            var info = await api.getUserInfo([ctx.userID]);
                            avatarUrl = info && info[ctx.userID] && info[ctx.userID].thumbSrc;
                            if (avatarUrl) avatarUrlCache.set(ctx.userID, avatarUrl);
                        } catch (_) { }
                    }
                }
                var stream = await avatarEffect.buildAvatarEffectStream(effectVal, avatarUrl);
                if (stream) {
                    var uploadedAvatar = await uploadAttachments([stream]);
                    if (uploadedAvatar && uploadedAvatar.length) {
                        var avatarKey = Object.keys(uploadedAvatar[0])[0];
                        payload0.send_type = 3;
                        if (payload0.text === "") payload0.text = null;
                        payload0.attachment_fbids = [String(uploadedAvatar[0][avatarKey])];
                    }
                }
            } catch (err) {
                log.warn("sendMessage", "avatar effect GIF attach failed: " + (err && err.message ? err.message : err));
            }
        }

        if (msg.attachment) {
            payload0.send_type = 3;
            if (payload0.text === "") payload0.text = null;
            payload0.attachment_fbids = [];

            var list = Array.isArray(msg.attachment) ? msg.attachment : [msg.attachment];
            var preuploaded = [];
            var toUpload = [];

            for (var i = 0; i < list.length; i++) {
                var item = list[i];
                if (Array.isArray(item) && item.length >= 2 && typeof item[0] === "string") {
                    preuploaded.push(String(item[1]));
                } else if (utils.isReadableStream(item)) {
                    toUpload.push(item);
                }
            }

            if (preuploaded.length) {
                payload0.attachment_fbids = payload0.attachment_fbids.concat(preuploaded);
            }

            if (Array.isArray(msg.forwardAttachmentIds) && msg.forwardAttachmentIds.length) {
                payload0.attachment_fbids = payload0.attachment_fbids.concat(msg.forwardAttachmentIds.map(String));
            }

            if (toUpload.length) {
                var uploaded = await uploadAttachments(toUpload);
                for (var f = 0; f < uploaded.length; f++) {
                    var key = Object.keys(uploaded[f])[0];
                    payload0.attachment_fbids.push(String(uploaded[f][key]));
                }
            }

            // Anything that was neither a pre-uploaded [type, id] pair nor a
            // readable stream (a Buffer, a file path, …) was silently skipped
            // above; if that was the whole attachment list the send would go
            // out as an attachment-less message with send_type 3 and the
            // caller would never know the file never left. Fail loudly so the
            // caller (or the HTTP fallback) can deal with it instead.
            if (list.length && !payload0.attachment_fbids.length) {
                throw new Error("Attachment should be a readable stream and not " + utils.getType(list[0]) + ".");
            }
        }

        var content = {
            app_id: "2220391788200892",
            payload: {
                tasks: [
                    {
                        label: "46",
                        payload: payload0,
                        queue_name: String(threadID),
                        task_id: 400,
                        failure_count: null
                    },
                    {
                        label: "21",
                        payload: {
                            thread_id: String(threadID),
                            last_read_watermark_ts: Date.now(),
                            sync_group: 1
                        },
                        queue_name: String(threadID),
                        task_id: 401,
                        failure_count: null
                    }
                ],
                epoch_id: epoch,
                version_id: "24804310205905615",
                data_trace_id: "#" + Buffer.from(String(Math.random())).toString("base64").replace(/=+$/, "")
            },
            request_id: requestId,
            type: 3
        };

        content.payload.tasks = content.payload.tasks.map(function (task) {
            return Object.assign({}, task, { payload: JSON.stringify(task.payload) });
        });
        content.payload = JSON.stringify(content.payload);

        return await publishLsRequestWithAck(mqttClient, content, requestId, null, String(threadID));
    }

    return async function sendMessage(msg, threadID, callback, replyToMessage, isSingleUser) {
        if (typeof callback === "string") {
            isSingleUser = replyToMessage;
            replyToMessage = callback;
            callback = function () { };
        } else if (typeof callback !== "function") {
            callback = function () { };
        }

        if (ctx.globalOptions && ctx.globalOptions.antiBan) {
            try {
                await globalAntiSuspension.prepareBeforeMessage(threadID, msg.body || "");
            } catch (err) {
                log.warn("AntiSuspension", "prepareBeforeMessage error: " + (err.message || err));
            }
        }

        // ── E2EE routing – sendMessageE2EE + sendMediaE2EE + downloadE2EEMedia ──
        // When the destination thread is an E2EE JID (contains "@"), route through
        // the Labyrinth native bridge instead of the MQTT/HTTP path.
        // (Also exposes api.downloadE2EEMedia for decrypting received attachments.)
        var _e2eeMod = require('../e2ee/e2ee');
        // Route to E2EE bridge whenever threadID is a JID — the "@" is definitive.
        // Also respect explicit enableE2EE flag as a fallback check.
        if (_e2eeMod.isE2EEChatJid(String(threadID))) {
            var _bridge = _e2eeMod.createBridge(ctx);
            var _form   = typeof msg === "string" ? { body: msg } : (msg || {});
            var _text   = String(_form.body || _form.text || "");
            var _atts   = !_form.attachment ? []
                : (Array.isArray(_form.attachment) ? _form.attachment : [_form.attachment]);
            var _sendOpts = {};
            var effectiveReplyToMsg = replyToMessage || (_form && (_form.replyToMessage || _form.replyTo));
            if (effectiveReplyToMsg) {
                _sendOpts.replyToId = String(effectiveReplyToMsg);
                var _rjid = global._e2eeSenderJidMap && global._e2eeSenderJidMap.get(String(effectiveReplyToMsg));
                if (_rjid) _sendOpts.replyToSenderJid = _rjid;
            }

            // ── E2EE @mention: convert FCA mentions [{tag,id}] → bridge format ──
            // The bridge (and native MxSendE2EEMessage) accepts:
            //   opts.mentions = [{ userId: "12345", offset: N, length: N }, ...]
            // where offset/length describe the *display name* (without leading @)
            // inside the message text — the same convention as the Labyrinth /
            // mautrix-meta mention protocol (textfmt/mentions.go: UTF-16 offsets).
            // For JS strings (all BMP characters) char offset == UTF-16 offset.
            if (Array.isArray(_form.mentions) && _form.mentions.length > 0) {
                var _bridgeMentions = [];
                for (var _mi = 0; _mi < _form.mentions.length; _mi++) {
                    var _m = _form.mentions[_mi]; if (!_m || !_m.id) continue;
                    var _tag         = String(_m.tag || "");
                    var _displayName = _tag.replace(/^@+/, "");
                    var _uid         = String(_m.id);
                    // Honour explicit fromIndex when provided by the caller (e.g.
                    // buildMentionData already computed it); otherwise scan the text.
                    var _searchFrom = typeof _m.fromIndex === "number" ? _m.fromIndex : 0;
                    var _idx = _text.indexOf(_tag, _searchFrom);
                    if (_idx >= 0) {
                        // Offset is the position of the display name (skip the "@")
                        _idx += _tag.length - _displayName.length;
                    } else {
                        // Fallback: find display name without "@" prefix
                        _idx = _text.indexOf(_displayName, _searchFrom);
                        if (_idx < 0) _idx = 0;
                    }
                    _bridgeMentions.push({ userId: _uid, offset: _idx, length: _displayName.length });
                }
                if (_bridgeMentions.length > 0) _sendOpts.mentions = _bridgeMentions;
            }

            var _e2eePromise = (async function () {
                var _last;
                var _mediaOk = 0;
                var _mediaErr = null;
                // sendMediaE2EE: send each attachment
                for (var _i = 0; _i < _atts.length; _i++) {
                    var _att = _atts[_i]; if (!_att) continue;
                    try {
                        var _buf;
                        if (Buffer.isBuffer(_att)) {
                            _buf = _att;
                        } else if (_att && typeof _att.read === "function") {
                            _buf = await new Promise(function (res, rej) {
                                var chunks = [];
                                _att.on("data", function (c) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)); });
                                _att.on("end",  function ()  { res(Buffer.concat(chunks)); });
                                _att.on("error", rej);
                            });
                        } else if (_att && _att.type === "Buffer" && Array.isArray(_att.data)) {
                            _buf = Buffer.from(_att.data);
                        } else { continue; }

                        var _mt = (_att.mediaType ? String(_att.mediaType).toLowerCase() : null)
                            || (function () {
                                var p = String(_att.path || _att.filename || "").split(".").pop().toLowerCase();
                                if (["jpg","jpeg","png","gif","webp","bmp"].includes(p)) return "image";
                                if (["mp4","mov","avi","mkv","webm"].includes(p))        return "video";
                                if (["mp3","ogg","oga","opus","wav","m4a","aac","flac"].includes(p)) return "audio";
                                return "document";
                            })();
                        var _mOpts = Object.assign({}, _sendOpts);
                        if (_i === 0 && _text) _mOpts.caption = _text;
                        if (!_mOpts.mimeType && _att.mimeType) _mOpts.mimeType = _att.mimeType;
                        if ((_mt === "file" || _mt === "document") && !_mOpts.filename)
                            _mOpts.filename = (_att.filename || _att.path || "file.bin").split(/[\\/]/).pop();
                        if (_att.duration != null) _mOpts.duration = Number(_att.duration);
                        if (_att.width    != null) _mOpts.width    = Number(_att.width);
                        if (_att.height   != null) _mOpts.height   = Number(_att.height);
                        if (_att.ptt  || _att.voice) _mOpts.ptt = true;

                        var _mRes = await _bridge.sendMedia(threadID, _mt, _buf, _mOpts);
                        _mediaOk++;
                        _last = { threadID: threadID, messageID: _mRes && _mRes.messageId ? String(_mRes.messageId) : undefined, isE2EE: true };
                        if (_last.messageID) {
                            global._e2eeMessageMap = global._e2eeMessageMap || new Map();
                            global._e2eeMessageMap.set(_last.messageID, String(threadID));
                            global._e2eeBotSentMsgIds = global._e2eeBotSentMsgIds || new Set();
                            global._e2eeBotSentMsgIds.add(_last.messageID);
                        }
                    } catch (_me) { if (!_mediaErr) _mediaErr = _me; log.error("E2EE", "sendMedia att#" + _i + " failed:", _me && _me.message ? _me.message : _me); }
                }
                // If the caller attached media and every attachment failed (or
                // had an unsupported type), surface the failure instead of
                // falling through to the text branch, which would deliver an
                // invisible zero-width-space message and report success for a
                // photo/video that never left.
                if (_atts.filter(Boolean).length > 0 && _mediaOk === 0) {
                    throw _mediaErr || new Error("E2EE send failed: unsupported attachment type (expected a Buffer or readable stream).");
                }
                // sendMessageE2EE: send text (if no attachments, or text wasn't used as caption)
                if (!_last || _atts.length === 0) {
                    var _tRes = await _bridge.sendMessage(threadID, _text || "\u200b", _sendOpts);
                    _last = { threadID: threadID, messageID: _tRes && _tRes.messageId ? String(_tRes.messageId) : undefined, isE2EE: true };
                    if (_last.messageID) {
                        global._e2eeMessageMap = global._e2eeMessageMap || new Map();
                        global._e2eeMessageMap.set(_last.messageID, String(threadID));
                        global._e2eeBotSentMsgIds = global._e2eeBotSentMsgIds || new Set();
                        global._e2eeBotSentMsgIds.add(_last.messageID);
                    }
                }
                return _last;
            })();

            // downloadE2EEMedia: exposed on api for received attachment decryption
            if (typeof api.downloadE2EEMedia !== "function") {
                api.downloadE2EEMedia = function (options) { return _bridge.downloadMedia(options); };
            }

            _e2eePromise.then(function (r) { callback(null, r); }).catch(function (e) { callback(e); });
            return _e2eePromise;
        }
        // ── end E2EE routing ───────────────────────────────────────────────────────

        var msgType = utils.getType(msg);
        var threadIDType = utils.getType(threadID);

        if (msgType !== "String" && msgType !== "Object") throw new Error("Message should be of type string or object and not " + msgType + ".");
        if (threadIDType !== "Array" && threadIDType !== "Number" && threadIDType !== "String") throw new Error("ThreadID should be of type number, string, or array and not " + threadIDType + ".");
        if (replyToMessage && utils.getType(replyToMessage) !== "String") throw new Error("replyToMessage should be of type string.");

        if (msgType === "String") msg = { body: msg };

        var disallowedProperties = Object.keys(msg).filter(function (prop) { return !allowedProperties[prop]; });
        if (disallowedProperties.length > 0) throw new Error("Disallowed props: `" + disallowedProperties.join(", ") + "`");

        const isAntiBan = ctx.globalOptions && ctx.globalOptions.antiBan;
        const configSource = (global.GoatBot && global.GoatBot.config) ? global.GoatBot.config : ctx.config || {};
        const enableTypingIndicator = typeof configSource.enableTypingIndicator !== 'undefined' ? configSource.enableTypingIndicator : ctx.config?.enableTypingIndicator;
        // antiBan keeps its humanized delay even when the visible typing
        // indicator is switched off, so gate only the indicator calls.
        const typingEnabled = enableTypingIndicator !== false;

        if (isAntiBan || enableTypingIndicator) {
            var delayMs = 1000;
            var showTyping = false;

            if (msg.body && msg.body.toString().trim().length > 0) {
                showTyping = true;
                if (isAntiBan) {
                    const text = msg.body.toString();
                    const charsPerSecond = 5 + Math.random() * 3; // 5 to 8 characters per second
                    const baseDelay = (text.length / charsPerSecond) * 1000;
                    delayMs = Math.min(4000, Math.max(1500, baseDelay + Math.random() * 500));
                } else {
                    delayMs = Number(configSource.typingDuration || ctx.config?.typingDuration || 4000);
                }
            } else if (isAntiBan) {
                // Simulate prep time for attachment/sticker
                delayMs = 1000 + Math.random() * 1000;
            } else {
                delayMs = 0;
            }

            if (delayMs > 0) {
                if (showTyping && typingEnabled) {
                    try { await api.sendTypingIndicator(true, threadID, () => {}); } catch (_) {}
                }
                await new Promise(resolve => setTimeout(resolve, delayMs));
                if (showTyping && typingEnabled) {
                    try { await api.sendTypingIndicator(false, threadID, () => {}); } catch (_) {}
                }
            }
        }

        var effectiveReply = replyToMessage || (msg && (msg.replyToMessage || msg.replyTo));

        // ── Effect guard ───────────────────────────────────────────────────
        // Effects travel as `power_up_style` on the MQTT/Lightspeed (/ls_req)
        // task payload. The legacy HTTP "mercury" endpoint (OldMessage) has no
        // equivalent field, so a message sent through that fallback loses its
        // effect with no error. If an effect was requested but MQTT isn't
        // connected yet, wait briefly for it instead of failing straight to
        // HTTP.
        var requestedEffect = pickEffect(msg);
        if (requestedEffect) {
            var mqttReady = ctx.mqttClient || global.mqttClient;
            if (!mqttReady) {
                var waited = 0;
                while (!mqttReady && waited < 5000) {
                    await new Promise(function (r) { setTimeout(r, 200); });
                    waited += 200;
                    mqttReady = ctx.mqttClient || global.mqttClient;
                }
            }
            if (!mqttReady) {
                log.warn(
                    "sendMessage",
                    "Effect '" + requestedEffect + "' requested but no MQTT client is connected " +
                    "(call api.listen()/api.listenMqtt() first). Falling back to HTTP will send the " +
                    "message as plain text — the effect will NOT appear."
                );
            }
        }
        // ─────────────────────────────────────────────────────────────────

        try {
            var result = await sendViaMqtt(msg, threadID, effectiveReply);
            if (typeof callback === "function") callback(null, result);
            return result;
        } catch (mqttErr) {
            // Definitive server rejection: the /ls_resp ack for this send
            // carried a `markOptimisticMessageFailed` step (flagged
            // `lsFailure` by publishLsRequestWithAck). The server has given a
            // final answer for this otid, so falling back to OldMessage/HTTP
            // would re-send the same message — a duplicate if the server did
            // in fact accept it. Surface the error instead; the index.js
            // wrapper likewise refuses to fall back for `lsFailure` errors.
            // Unconfirmed outcomes (publish timeout, missing ack, transport
            // errors) still take the HTTP fallback below.
            if (mqttErr && mqttErr.lsFailure) {
                log.error("sendMessage", "Server rejected the send (no HTTP fallback, would duplicate): " + mqttErr.message);
                throw mqttErr;
            }
            if (requestedEffect) {
                log.warn(
                    "sendMessage",
                    "MQTT send failed (" + (mqttErr && mqttErr.message) + ") — falling back to HTTP. " +
                    "Effect '" + requestedEffect + "' will be lost on this send."
                );
            } else {
                log.warn("sendMessage", "MQTT send failed, falling back to HTTP: " + (mqttErr && mqttErr.message));
            }
            try {
                globalAntiSuspension.checkAccountHealth(mqttErr);
            } catch (_) {}

            const wrapCallback = (err, res) => {
                if (err) {
                    try {
                        globalAntiSuspension.checkAccountHealth(err);
                    } catch (_) {}
                }
                if (typeof callback === "function") callback(err, res);
            };

            return api.OldMessage(msg, threadID, wrapCallback, effectiveReply, isSingleUser);
        }
    };
};
