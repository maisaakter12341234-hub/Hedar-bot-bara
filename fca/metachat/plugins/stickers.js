"use strict";

// stickers — the unified "music sticker" entry point: search + send a
// Messenger music sticker card in one call.
//
// Mechanism (two existing plugins composed):
//   1. Catalogue search — `api.searchMusic(query, { limit })` looks the song
//      up in the Messenger / Facebook Stories music catalogue and returns
//      relevance-ordered track objects (title / artist / audioUrl / ids).
//   2. Lightspeed send — `api.sendMusicSticker(track, threadID)` publishes a
//      SendMessage task (label 46) on /ls_req with `send_type: 6`
//      ("external media") carrying the track's progressive audio URL;
//      Messenger renders that as the playable music card / sticker.
//
// Usage:
//   api.stickers(trackObject, threadID[, callback])
//   api.stickers("song name", threadID[, callback])  // searches, sends first hit
//
// Resolves / calls back with { messageID, threadID, songID, title, artist }.

module.exports = function (defaultFuncs, api, ctx) {
  return function stickers(input, threadID, callback) {
    var cb = typeof callback === "function" ? callback : null;

    var promise = (async function () {
      if (typeof api.sendMusicSticker !== "function") {
        throw new Error(
          "stickers: api.sendMusicSticker is not available — " +
          "includes/metachat/plugins/sendMusicSticker.js is missing or failed to load."
        );
      }

      var track = input;

      if (typeof input === "string") {
        if (typeof api.searchMusic !== "function") {
          throw new Error(
            "stickers: api.searchMusic is not available — " +
            "includes/metachat/plugins/searchMusic.js is missing or failed to load."
          );
        }
        var query = input.trim();
        var results = await api.searchMusic(query, { limit: 20 });
        if (!results || !results.length) {
          throw new Error("No song found for: " + query);
        }
        // searchMusic results are relevance-ordered — the first hit wins.
        track = results[0];
      } else if (!track || typeof track !== "object") {
        throw new Error("stickers: pass a searchMusic track object or a song name string.");
      }

      var info = await api.sendMusicSticker(track, threadID);

      return {
        messageID: info && info.messageID,
        threadID: info && info.threadID ? info.threadID : (threadID == null ? threadID : String(threadID)),
        songID: info && info.songID != null
          ? info.songID
          : (track.audio_cluster_id || track.songId || track.id || null),
        title: track.title || track.canonical_title || "",
        artist: track.artist || track.display_artist || ""
      };
    })();

    if (cb) {
      // Return the handled chain, not the raw promise: a callback-style
      // caller that ignores the return value must not get an unhandled
      // rejection from it.
      return promise.then(function (info) { cb(null, info); }, function (err) { cb(err); });
    }
    return promise;
  };
};
