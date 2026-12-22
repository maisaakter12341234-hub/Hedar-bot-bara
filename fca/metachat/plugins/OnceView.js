"use strict";

/**
 * OnceView.js — view-once (once-view) media support: send / received / show.
 *
 *   api.OnceView.isViewOnce(event, att?)   -> boolean
 *   api.OnceView.track(event)              -> Promise<record|null>   (RECEIVED)
 *   api.OnceView.onReceived(fn)            -> unsubscribe()          (RECEIVED)
 *   api.OnceView.get(messageID)            -> record|null
 *   api.OnceView.show(messageID, threadID, cb?)  (SHOW)  re-sends cached media
 *   api.OnceView.send(threadID, media, opts)     (SEND)  view-once media
 *   api.OnceView.command({event, args})    `!once` / `!once -s` handler
 *   api.OnceView.capabilities()            -> what is / is not verified
 *   api.OnceView.clear()
 *
 * Design notes (read before relying on this)
 * ------------------------------------------
 * RECEIVED  The rebuilt native lib (extra/build/messagix.*) tags every media
 *           attachment that arrived inside a ConsumerApplication.ViewOnceMessage
 *           with `viewOnce: true`; `e2ee/e2ee.js` maps that to `isViewOnce` on
 *           both `event.attachments` and `messageReply.attachments`. isViewOnce()
 *           also still accepts the other spellings used by the Messenger app /
 *           HAR capture (`ephemerality_type: VIEW_ONCE`,
 *           `message_ephemerality_type: 1`, `is_ephemeral`, `viewOnce`, ...) so
 *           it keeps working on a stock binary. Set `OnceView.trackAll = true`
 *           to cache *every* media message.
 * SHOW      Replays cached media into the SAME thread it arrived in only, for a
 *           limited TTL, then the bytes are deleted from disk.
 * SEND      The bundled Mx* send options carry a `viewOnce` field only when the
 *           native lib was rebuilt with extra/viewonce-go.patch (it wraps the
 *           image/video in ConsumerApplication.ViewOnceMessage). On a stock
 *           binary the field is ignored and a plain sendE2EEImage() would
 *           silently produce a NORMAL (permanent) photo, so send() FAILS CLOSED:
 *           it only sends when `config.e2ee.onceViewNativeSend === true`. It
 *           never falls back to a normal send.
 */

const fs = require("fs");
const path = require("path");
const axios = require("axios");

const CACHE_DIR = path.join(__dirname, "..", "cache", "onceview");
const TTL_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 200;
const MEDIA_TYPES = new Set(["photo", "video", "animated_image", "audio", "sticker"]);
const MIME_EXT = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
  "audio/mpeg": "mp3", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/wav": "wav",
};

const ONCE_RE = /view_?once|seen_?once|ephemeral|_once$/i;

function flagged(o) {
  if (!o || typeof o !== "object") return false;
  if (o.isViewOnce || o.viewOnce || o.is_view_once || o.view_once || o.isOnce) return true;
  if (o.is_ephemeral === true || o.is_ephemeral === "true" || o.isEphemeral === true) return true;
  if (o.message_ephemerality_type === 1 || o.messageEphemeralityType === 1) return true;
  const t = o.ephemerality_type || o.ephemeralityType || o.ephemeralType;
  return typeof t === "string" ? ONCE_RE.test(t) : false;
}

module.exports = function (defaultFuncs, api, ctx) {
  const store = new Map(); // messageID -> { threadID, senderID, atts[], expiry }
  const listeners = new Set();
  const cfg = {
    trackAll: false,
    get nativeSend() {
      const g = (ctx && ctx.globalOptions) || {};
      return g.onceViewNativeSend === true;
    },
  };

  const ensureDir = () => fs.mkdirSync(CACHE_DIR, { recursive: true });
  const rm = (p) => { try { fs.unlinkSync(p); } catch (_) {} };

  function prune() {
    const now = Date.now();
    for (const [id, rec] of store) {
      if (rec.expiry < now) { rec.atts.forEach((a) => a.localPath && rm(a.localPath)); store.delete(id); }
    }
    while (store.size > MAX_ENTRIES) {
      const id = store.keys().next().value;
      (store.get(id).atts || []).forEach((a) => a.localPath && rm(a.localPath));
      store.delete(id);
    }
  }
  const sweeper = setInterval(prune, 5 * 60 * 1000);
  if (sweeper.unref) sweeper.unref();

  function isViewOnce(event, att) {
    if (flagged(att) || flagged(event)) return true;
    if (event && event.e2ee && flagged(event.e2ee)) return true;
    return /view_?once|ephemeral/i.test(String((event && event.type) || ""));
  }

  function extOf(att) {
    const m = att && att.mimeType && MIME_EXT[String(att.mimeType).toLowerCase()];
    if (m) return m;
    const e = String((att && (att.filename || att.fileName)) || "").split(".").pop().toLowerCase();
    if (/^[a-z0-9]{2,5}$/.test(e)) return e;
    return att && att.type === "video" ? "mp4" : att && att.type === "audio" ? "ogg" : "jpg";
  }

  // Bytes must be pulled immediately: the CDN URL (or the local E2EE media URL) expires fast.
  async function download(att) {
    if (att.isE2EE && !/^https?:\/\//.test(att.url || "") && typeof api.resolveE2EEAttachment === "function") {
      att = await api.resolveE2EEAttachment(att);
    }
    if (!att || !/^https?:\/\//.test(att.url || "")) return null;
    ensureDir();
    const dest = path.join(CACHE_DIR, `${Date.now()}_${Math.random().toString(36).slice(2, 10)}.${extOf(att)}`);
    const res = await axios.get(att.url, { responseType: "arraybuffer", timeout: 30000 });
    fs.writeFileSync(dest, Buffer.from(res.data));
    return dest;
  }

  // ── RECEIVED ────────────────────────────────────────────────────────────
  async function track(event) {
    try {
      prune();
      if (!event || !event.messageID) return null;
      const media = (Array.isArray(event.attachments) ? event.attachments : []).filter((a) => a && MEDIA_TYPES.has(a.type));
      if (!media.length) return null;
      const once = media.some((a) => isViewOnce(event, a));
      if (!once && !cfg.trackAll) return null;

      const rec = {
        messageID: String(event.messageID),
        threadID: String(event.threadID),
        senderID: String(event.senderID),
        viewOnce: once,
        atts: [],
        expiry: Date.now() + TTL_MS,
      };
      for (const a of media) {
        let localPath = null;
        try { localPath = await download(a); } catch (_) {}
        rec.atts.push({ type: a.type, mimeType: a.mimeType, filename: a.filename || a.fileName, localPath });
      }
      store.set(rec.messageID, rec);
      listeners.forEach((fn) => { try { fn(rec, event); } catch (_) {} });
      return rec;
    } catch (_) {
      return null; // never break event dispatch
    }
  }

  function onReceived(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function get(messageID) {
    prune();
    return store.get(String(messageID)) || null;
  }

  // ── SHOW ────────────────────────────────────────────────────────────────
  function show(messageID, threadID, callback) {
    return new Promise((resolve, reject) => {
      const done = (err, info) => {
        if (typeof callback === "function") callback(err, info);
        return err ? reject(err) : resolve(info);
      };
      const rec = get(messageID);
      if (!rec) return done(new Error("OnceView.show: media not cached (expired or never seen)"));
      if (String(threadID) !== rec.threadID) {
        return done(new Error("OnceView.show: media can only be shown in the thread it was sent to"));
      }
      const files = rec.atts.filter((a) => a.localPath && fs.existsSync(a.localPath));
      if (!files.length) return done(new Error("OnceView.show: media bytes are no longer available"));
      const streams = files.map((a) => fs.createReadStream(a.localPath).on("error", () => {}));
      api.sendMessage({ body: "📸 Once-view media", attachment: streams }, rec.threadID, (err, info) => {
        streams.forEach((s) => { try { s.close(); } catch (_) {} });
        done(err || null, info);
      });
    });
  }

  // ── SEND ────────────────────────────────────────────────────────────────
  async function toBuffer(media) {
    if (Buffer.isBuffer(media)) return media;
    if (typeof media === "string") return fs.readFileSync(media);
    if (media && typeof media.on === "function") {
      const chunks = [];
      for await (const c of media) chunks.push(Buffer.from(c));
      return Buffer.concat(chunks);
    }
    throw new Error("OnceView.send: media must be a Buffer, file path or stream");
  }

  async function send(threadID, media, opts) {
    const o = opts || {};
    const jid = String(threadID);
    if (!jid.includes("@")) {
      throw new Error("OnceView.send: only E2EE threads are supported — the non-E2EE (Lightspeed) view-once field is not verified");
    }
    if (!cfg.nativeSend) {
      throw new Error("OnceView.send refused: the bundled native lib has no viewOnce send option, so this would go out as a NORMAL photo. " +
        "Set globalOptions.onceViewNativeSend = true only after rebuilding it with that option.");
    }
    const bridge = ctx._e2eeBridge;
    if (!bridge) throw new Error("OnceView.send: E2EE bridge not connected");
    const type = String(o.type || "image").toLowerCase();
    if (type !== "image" && type !== "video") throw new Error("OnceView.send: type must be image or video");
    const buf = await toBuffer(media);
    return bridge.sendMedia(jid, type, buf, Object.assign({}, o, { viewOnce: true }));
  }

  // ── COMMAND (`!once`, `!once -s`) ───────────────────────────────────────
  // Whole command lives here so it ships with metachat; modules/commands/once.js
  // is only a thin loader entry (prefix / cooldown / permission handling).
  async function command({ event, args }) {
    const { threadID, messageID, messageReply } = event;
    const say = (m) => api.sendMessage(m, threadID, messageID);
    if (!messageReply) {
      return say("📸 Photo/video te reply kore `!once` (view-once pathate) ba `!once -s` (view-once dekhte) likhun.");
    }
    const wantShow = (args || []).some((a) => /^-s$|^-show$|^show$/i.test(a));
    const medias = (messageReply.attachments || []).filter((a) => a && ["photo", "video", "animated_image"].includes(a.type));
    const resolve = async (a) => {
      if (a.isE2EE && !/^https?:\/\//.test(a.url || "") && typeof api.resolveE2EEAttachment === "function") {
        a = await api.resolveE2EEAttachment(a);
      }
      return a && /^https?:\/\//.test(a.url || "") ? a : null;
    };

    if (wantShow) {
      try { await show(messageReply.messageID, threadID); return; } catch (_) { /* fall back below */ }
      if (!medias.length) return say("⚠️ Ei message e kono photo/video paoa jayni (ba expire hoye geche).");
      try {
        const streams = [];
        for (const m of medias) {
          const a = await resolve(m);
          if (a) streams.push((await axios.get(a.url, { responseType: "stream", timeout: 30000 })).data);
        }
        if (!streams.length) return say("⚠️ Media ta ar paoa jachche na (expire hoye geche).");
        return api.sendMessage({ body: "📸 Once-view media", attachment: streams }, threadID, messageID);
      } catch (e) {
        return say("⚠️ Media show kora gelo na: " + (e && e.message ? e.message : e));
      }
    }

    if (!medias.length) return say("⚠️ Photo/video te reply kore `!once` likhun.");
    try {
      const a = await resolve(medias[0]);
      if (!a) return say("⚠️ Media download kora gelo na.");
      const res = await axios.get(a.url, { responseType: "arraybuffer", timeout: 30000 });
      await send(threadID, Buffer.from(res.data), {
        type: a.type === "video" ? "video" : "image",
        mimeType: a.mimeType,
        replyToId: messageID,
      });
    } catch (e) {
      // Fail closed: never resend as a normal (permanent) photo.
      return say("⚠️ View-once send hoy nai (normal photo pathano hoy nai):\n" + (e && e.message ? e.message : e));
    }
  }

  function capabilities() {
    return {
      received: "flagged by the native lib (attachment.viewOnce -> isViewOnce); also falls back to the event-flag spellings",
      show: "same-thread replay from a 30 min disk cache",
      send: cfg.nativeSend ? "enabled (bundled native lib carries the viewOnce option)" : "disabled (fails closed)",
    };
  }

  function clear() {
    for (const rec of store.values()) rec.atts.forEach((a) => a.localPath && rm(a.localPath));
    store.clear();
  }

  return {
    isViewOnce, track, onReceived, get, show, send, command, capabilities, clear,
    get trackAll() { return cfg.trackAll; },
    set trackAll(v) { cfg.trackAll = !!v; },
  };
};
