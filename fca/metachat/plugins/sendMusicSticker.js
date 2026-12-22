"use strict";

// Send a Messenger music card for a catalogue track.
//
// The retired `messaging/*` HTTP endpoints no longer work, so this goes out the
// same way sendMessage does: a Lightspeed batch published on /ls_req, matched
// back by request_id. The card is a SendMessage task (label 46) with
// `send_type: 6` ("external media") carrying the track's progressive audio URL
// in `url`; Messenger renders that as the playable music card. `text` becomes
// the caption under it.
//
// Verified against a live account (2026-10-24). Two things are load-bearing and
// were the reason an earlier attempt failed with `markOptimisticMessageFailed`:
//   * `source` must be 2097153 (0 is rejected), and
//   * `version_id` must be 24804310205905615 (the /ls_req helper's default is
//     rejected).
// `send_type: 3` with `attachment_fbids`, and every XMA field (`xma_dataclass`,
// `xma_template_type: 3046`, `music_attachment`) are rejected; a native XMA
// music sticker needs the `insertXmaAttachment` table task, which this client
// does not implement. The card above is what this client can send.

const makeLs = require("../lsRequest");
const utils = require("../utils");

const SOURCE = 2097153;
const SEND_TYPE_EXTERNAL_MEDIA = 6;
const VERSION_ID = "24804310205905615";
const SEND_TASK_ID = 400;
const MARK_READ_TASK_ID = 401;

const EMPTY_METADATA = JSON.stringify({
  media_accessibility_metadata: { alt_text: null }
});

// Accepts a searchMusic result, a bare audio cluster id / song id, or a partial
// object that still carries a playable URL.
function resolveTrack(track) {
  if (track == null) return null;
  if (typeof track === "string" || typeof track === "number") {
    return { id: String(track), title: "", url: "" };
  }
  if (typeof track !== "object") return null;

  const url = track.audioUrl
    || track.progressive_download_url
    || track.fast_start_progressive_download_url
    || track.web_30s_preview_download_url
    || track.url
    || "";
  if (!url) return null;

  const id = track.audio_cluster_id || track.audioClusterId || track.songId || track.id;
  return {
    id: id == null ? null : String(id),
    title: track.title || track.canonical_title || "",
    artist: track.artist || track.display_artist || "",
    url: url
  };
}

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function sendMusicSticker(track, threadID, callback) {
    const cb = typeof callback === "function" ? callback : null;

    const resolved = resolveTrack(track);
    if (!resolved || !resolved.url) {
      const err = new Error("sendMusicSticker: pass a searchMusic result or a track with a playable audio URL.");
      if (cb) return cb(err);
      return Promise.reject(err);
    }
    if (threadID == null) {
      const err = new Error("sendMusicSticker: please pass a threadID.");
      if (cb) return cb(err);
      return Promise.reject(err);
    }

    const tid = String(threadID);
    const payload = {
      thread_id: tid,
      otid: utils.generateOfflineThreadingID(),
      source: SOURCE,
      send_type: SEND_TYPE_EXTERNAL_MEDIA,
      sync_group: 1,
      mark_thread_read: 1,
      text: resolved.title || null,
      initiating_source: 0,
      skip_url_preview_gen: 0,
      text_has_links: 0,
      multitab_env: 0,
      metadata_dataclass: EMPTY_METADATA,
      url: resolved.url
    };

    const promise = ls([
      {
        label: "46",
        payload: payload,
        queue_name: tid,
        task_id: SEND_TASK_ID
      },
      {
        label: "21",
        payload: {
          thread_id: tid,
          last_read_watermark_ts: Date.now(),
          sync_group: 1
        },
        queue_name: tid,
        task_id: MARK_READ_TASK_ID
      }
    ], { versionId: VERSION_ID }).then(function (info) {
      return {
        messageID: info && info.messageID,
        threadID: info && info.threadID ? info.threadID : tid,
        songID: resolved.id
      };
    });

    if (cb) {
      // Return the handled chain, not the raw ls() promise: a callback-style
      // caller that ignores the return value must not get an unhandled
      // rejection from it, and promise-style callers get the same normalized
      // { messageID, threadID, songID } shape the callback receives.
      return promise.then(function (info) { cb(null, info); }, function (err) { cb(err); });
    }
    return promise;
  };
};
