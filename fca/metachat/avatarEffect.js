"use strict";

/**
 * Avatar "send effects" (power_up_style 1000-1003) only render when the
 * message also carries an animated image attachment. The Lightspeed payload
 * stores the style on its own (verified: `p.style.asLong` reaches the sync
 * delta), but the Messenger client has nothing to draw for an avatar effect
 * unless a GIF is attached to the same message — so the message arrives as
 * plain text.
 *
 * The GIF for each avatar effect is kept on disk under `effact/` and uploaded
 * to Facebook on every send so the message carries a fresh attachment id next
 * to `power_up_style`. (The upload id is intentionally not cached: a stale id
 * cannot be reused across sends.)
 */

const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");

const EFFACT_DIR = path.join(__dirname, "effact");

const AVATAR_EFFECT_IDS = {
  avatar_love: 1000,
  avatar_angry: 1001,
  avatar_anger: 1001,
  avatar_laugh: 1002,
  avatar_cry: 1003,
};

// Local animated GIF backing each avatar effect id.
const EFFECT_FILES = {
  1000: "avatar_love.gif",
  1001: "avatar_angry.gif",
  1002: "avatar_laugh.gif",
  1003: "avatar_cry.gif",
};

function isAvatarEffect(effect) {
  if (effect === null || effect === undefined) return false;
  if (typeof effect === "number") return Object.values(AVATAR_EFFECT_IDS).includes(effect);
  const key = String(effect).trim().toLowerCase();
  return Boolean(AVATAR_EFFECT_IDS[key]) || Object.values(AVATAR_EFFECT_IDS).includes(Number(key));
}

function effectId(effect) {
  if (typeof effect === "number") return effect;
  const key = String(effect).trim().toLowerCase();
  if (AVATAR_EFFECT_IDS[key]) return AVATAR_EFFECT_IDS[key];
  const num = Number(key);
  return Object.values(AVATAR_EFFECT_IDS).includes(num) ? num : null;
}

// Pulls the effect value off the properties the plugins accept (kept in sync
// with sendMessage.js / OldMessage.js).
const EFFECT_ALIASES = [
  "textEffect", "power_up_style",
];

function pickEffect(msg) {
  if (!msg || typeof msg !== "object") return null;
  for (const alias of EFFECT_ALIASES) {
    if (msg[alias] !== undefined && msg[alias] !== null && msg[alias] !== "") return msg[alias];
  }
  return null;
}

function localEffectPath(id) {
  const file = EFFECT_FILES[id];
  return file ? path.join(EFFACT_DIR, file) : null;
}

// Reads the on-disk GIF for an avatar effect. Returns null when the effect has
// no backing file (e.g. an avatar id added later without artwork).
function readLocalEffectGif(id) {
  const filePath = localEffectPath(id);
  if (!filePath) return null;
  try {
    return fs.readFileSync(filePath);
  } catch (err) {
    return null;
  }
}

// True when the effect has an on-disk GIF, so callers can skip the avatar
// fetch needed only by the fallback renderer.
function hasLocalEffect(effect) {
  return Boolean(readLocalEffectGif(effectId(effect)));
}

// Fallback renderer used only when an avatar effect has no on-disk GIF: draws
// the sender's avatar with an emotion overlay. canvas/gifwrap are required
// lazily so the file-backed path never depends on them being installed.
const RENDER_SIZE = 240;
const RENDER_FRAMES = 16;
const RENDER_FRAME_DELAY_CENTISECS = 6;

const RECIPES = {
  1000: { tint: "#3a1030", accent: "#ff3c6e", glyphs: ["\u2764"], label: "love" },
  1001: { tint: "#3a1010", accent: "#ff5a2b", glyphs: ["\uD83D\uDD25", "\uD83D\uDCA2"], label: "angry" },
  1002: { tint: "#3a2f0a", accent: "#ffd23c", glyphs: ["\uD83D\uDE02", "\u2728"], label: "laugh" },
  1003: { tint: "#0a2440", accent: "#4fb8ff", glyphs: ["\uD83D\uDCA7"], label: "cry" },
};

async function renderAvatarEffectGif(id, avatarUrl) {
  const { createCanvas, loadImage } = require("@napi-rs/canvas");
  const { GifCodec, GifFrame, GifUtil } = require("gifwrap");

  const recipe = RECIPES[id] || RECIPES[1000];
  let photo = null;
  if (avatarUrl) {
    try {
      const res = await fetch(avatarUrl, { redirect: "follow" });
      if (res.ok) photo = await loadImage(Buffer.from(await res.arrayBuffer()));
    } catch (_) {
      photo = null;
    }
  }

  const canvas = createCanvas(RENDER_SIZE, RENDER_SIZE);
  const ctx = canvas.getContext("2d");
  const frames = [];
  const cx = RENDER_SIZE / 2;
  const cy = RENDER_SIZE / 2;
  const radius = 74;

  for (let f = 0; f < RENDER_FRAMES; f++) {
    const t = f / RENDER_FRAMES;
    ctx.clearRect(0, 0, RENDER_SIZE, RENDER_SIZE);
    ctx.fillStyle = recipe.tint;
    ctx.fillRect(0, 0, RENDER_SIZE, RENDER_SIZE);

    const pulse = 1 + 0.045 * Math.sin(t * Math.PI * 2);
    const r = radius * pulse;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    if (photo) {
      ctx.drawImage(photo, cx - r, cy - r, r * 2, r * 2);
    } else {
      ctx.fillStyle = recipe.accent;
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold " + Math.round(r * 1.1) + "px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("\u263A", cx, cy);
    }
    ctx.restore();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.lineWidth = 6;
    ctx.strokeStyle = recipe.accent;
    ctx.stroke();

    for (let i = 0; i < 7; i++) {
      const phase = (t + i / 7) % 1;
      const x = cx + Math.sin(i * 1.7 + t * 6) * 78;
      const y = RENDER_SIZE - phase * (RENDER_SIZE + 30);
      ctx.globalAlpha = 1 - phase;
      ctx.font = "24px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(recipe.glyphs[i % recipe.glyphs.length], x, y);
    }
    ctx.globalAlpha = 1;

    const frame = new GifFrame(RENDER_SIZE, RENDER_SIZE, Buffer.from(ctx.getImageData(0, 0, RENDER_SIZE, RENDER_SIZE).data));
    frame.delayCentisecs = RENDER_FRAME_DELAY_CENTISECS;
    frame.disposalMethod = 2;
    GifUtil.quantizeDekker(frame, 256);
    frames.push(frame);
  }

  const gif = await new GifCodec().encodeGif(frames, { loops: 0 });
  return gif.buffer;
}

/**
 * Build the avatar-effect GIF buffer: the on-disk file when present, otherwise
 * a freshly rendered fallback.
 * @param {string|number} effect effect name or id
 * @param {string} [avatarUrl] the sender's profile picture URL (fallback renderer only)
 * @returns {Promise<Buffer|null>}
 */
// Rendered GIFs are cached per effect + avatar: rendering (canvas frames +
// GIF encode) and fetching the avatar are the slow part of an effect send,
// and the result only changes when the bot's profile picture does.
const gifCache = new Map();

async function buildAvatarEffectGif(effect, avatarUrl) {
  const id = effectId(effect);
  if (!id) return null;

  const local = readLocalEffectGif(id);
  if (local) return local;

  const cacheKey = id + "|" + (avatarUrl || "");
  if (!gifCache.has(cacheKey)) {
    gifCache.set(cacheKey, renderAvatarEffectGif(id, avatarUrl).catch(() => null));
  }

  const buffer = await gifCache.get(cacheKey);
  if (!buffer) gifCache.delete(cacheKey);
  return buffer;
}

/**
 * Build the GIF and wrap it as a readable stream ready for the MQTT/HTTP
 * uploader. The caller uploads this on every send and uses the returned
 * attachment id alongside `power_up_style`.
 * @returns {Promise<import('stream').Readable|null>}
 */
async function buildAvatarEffectStream(effect, avatarUrl) {
  const id = effectId(effect);
  const buffer = await buildAvatarEffectGif(effect, avatarUrl);
  if (!buffer) return null;

  const filePath = localEffectPath(id);
  const stream = Readable.from(buffer);
  // The uploader derives the MIME type from `path`/`_contentType`; without a
  // .gif name it falls back to application/octet-stream and the upload is
  // rejected as a non-image.
  stream.path = filePath ? path.basename(filePath) : "avatar_effect_" + (id || "0") + ".gif";
  stream._contentType = "image/gif";
  return stream;
}

module.exports = {
  AVATAR_EFFECT_IDS,
  EFFECT_FILES,
  isAvatarEffect,
  effectId,
  pickEffect,
  hasLocalEffect,
  buildAvatarEffectGif,
  buildAvatarEffectStream,
};
