"use strict";

// Search the Messenger / Facebook Stories music catalogue.
//
// Facebook rotates the RelayModern persisted queries used by the composer, so a
// doc_id that worked when this plugin was written can start answering with a
// well-formed but EMPTY connection — HTTP 200, `edges: []`, `has_next_page:
// true`. The command then silently reported "no songs found". To stay working we
// try a list of known catalogue queries in order and parse the response
// liberally: first the documented connection path, then a deep scan for anything
// shaped like an AudioAsset. That survives the schema change where the typeahead
// query nests tracks under `sub_items` and names them with `display_title.text`
// / `display_subtitle.text` instead of `title` / `display_artist`.

var utils = require("../utils");

module.exports = function (defaultFuncs, api, ctx) {
  var GRAPHQL_URL = "https://www.facebook.com/api/graphql/";
  var MAX_COUNT = 50;
  var DEFAULT_COUNT = 20;

  // Ordered catalogue queries. The first one that yields tracks wins, so a
  // retired/rotated doc_id (which returns an empty connection rather than an
  // error) falls through to the next.
  var QUERIES = [
    {
      friendlyName: "StoriesCreateMusicSelectorMainPageQuery",
      docId: "23943555345255534",
      product: "FB_CAMERA"
    },
    {
      friendlyName: "useMWInboxTrayMusicNoteTypeaheadDataSourceQuery",
      docId: "24439058322365411",
      product: "FB_NOTES"
    }
  ];

  function textOf(node) {
    if (node == null) return "";
    if (typeof node === "string") return node;
    if (typeof node === "object") {
      if (typeof node.text === "string") return node.text;
      if (typeof node.value === "string") return node.value;
    }
    return "";
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return "0:00";
    var total = Math.round(ms / 1000);
    return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
  }

  function firstUrl(list) {
    if (!Array.isArray(list)) return null;
    for (var i = 0; i < list.length; i++) {
      var url = list[i] && (list[i].url || list[i].uri);
      if (typeof url === "string" && url) return url;
    }
    return null;
  }

  function audioUrlOf(asset) {
    return firstUrl(asset.progressive_download)
      || asset.fast_start_progressive_download_url
      || asset.web_30s_preview_download_url
      || asset.progressive_download_url
      || asset.playable_url
      || null;
  }

  // Map a raw asset node to the public track shape. Returns null when the node
  // carries no playable URL — the one field the command cannot do without.
  function toTrack(asset) {
    if (!asset || typeof asset !== "object") return null;

    var audioUrl = audioUrlOf(asset);
    if (typeof audioUrl !== "string" || !audioUrl) return null;

    var id = asset.id != null ? String(asset.id)
      : asset.display_id != null ? String(asset.display_id)
        : asset.song_id != null ? String(asset.song_id)
          : null;
    if (!id) return null;

    // The sticker/card send takes the audio *cluster* id (`song_id` on the
    // typeahead shape); for the main catalogue it is the asset id.
    var clusterId = asset.song_id != null ? String(asset.song_id)
      : asset.audio_cluster_id != null ? String(asset.audio_cluster_id)
        : id;

    var title = textOf(asset.title) || textOf(asset.display_title) || textOf(asset.canonical_title) || "Unknown title";
    var artist = textOf(asset.display_artist) || textOf(asset.display_subtitle) || textOf(asset.artist) || "Unknown artist";
    var album = textOf(asset.album_title) || textOf(asset.album) || "";
    var durationMs = Number(asset.duration_in_ms || asset.duration_ms) || 0;
    var cover = (asset.cover_artwork && asset.cover_artwork.uri)
      || (asset.display_image && asset.display_image.uri)
      || null;

    return {
      id: id,
      songId: id,
      audio_cluster_id: clusterId,
      title: title,
      artist: artist,
      album: album,
      durationMs: durationMs,
      duration: formatDuration(durationMs),
      image: typeof cover === "string" ? cover : null,
      audioUrl: audioUrl
    };
  }

  // An AudioAsset either declares its __typename or looks like one (playable
  // download + a title-ish field).
  function looksLikeAudioAsset(node) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return false;
    if (node.__typename === "AudioAsset") return true;
    if (!audioUrlOf(node)) return false;
    return !!(textOf(node.title) || textOf(node.display_title) || textOf(node.canonical_title));
  }

  function collectFromEdges(container) {
    var out = [];
    var edges = container && container.items && Array.isArray(container.items.edges)
      ? container.items.edges
      : [];
    for (var i = 0; i < edges.length; i++) {
      var node = edges[i] && edges[i].node;
      if (!node) continue;
      var candidates = [];
      if (node.item) candidates.push(node.item);
      if (Array.isArray(node.sub_items)) candidates = candidates.concat(node.sub_items);
      for (var j = 0; j < candidates.length; j++) {
        var track = toTrack(candidates[j]);
        if (track) out.push(track);
      }
    }
    return out;
  }

  // Deep scan: walk the whole data tree and collect anything that maps to a
  // track. Used when the documented connection path yields nothing (rotated
  // schema) so a field-name change does not silently produce zero results.
  function collectByScan(root) {
    var out = [];
    var seen = {};
    var visited = 0;
    var MAX_NODES = 20000;

    function walk(node) {
      if (!node || typeof node !== "object" || visited > MAX_NODES) return;
      visited++;
      if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) walk(node[i]);
        return;
      }
      if (looksLikeAudioAsset(node)) {
        var track = toTrack(node);
        if (track && !seen[track.id]) {
          seen[track.id] = true;
          out.push(track);
        }
      }
      for (var key in node) {
        if (Object.prototype.hasOwnProperty.call(node, key)) walk(node[key]);
      }
    }

    walk(root);
    return out;
  }

  function parseResponse(res) {
    var data = res && res.data;
    if (!data) return [];
    var container = data.xfb_music_picker_connection_container;
    var tracks = collectFromEdges(container);
    if (!tracks.length) tracks = collectByScan(data);

    var seen = {};
    var unique = [];
    for (var i = 0; i < tracks.length; i++) {
      if (!seen[tracks[i].id]) {
        seen[tracks[i].id] = true;
        unique.push(tracks[i]);
      }
    }
    return unique;
  }

  function buildForm(query, count, descriptor, cursor) {
    var params = { first: count };
    if (query) params.search_text = query;
    if (cursor) params.after = String(cursor);

    var form = {
      av: ctx.userID,
      __user: ctx.userID,
      __a: "1",
      __req: "1",
      fb_api_caller_class: "RelayModern",
      fb_api_req_friendly_name: descriptor.friendlyName,
      doc_id: descriptor.docId,
      variables: JSON.stringify({ params: params, product: descriptor.product }),
      server_timestamps: "true"
    };
    if (ctx.fb_dtsg) form.fb_dtsg = ctx.fb_dtsg;
    // `jazoest` is the ttstamp derived from fb_dtsg; makeDefaults fills it in
    // too, but setting it here keeps the request explicit.
    if (ctx.ttstamp) form.jazoest = ctx.ttstamp;
    return form;
  }

  function runQuery(query, count, descriptor, cursor) {
    return defaultFuncs
      .post(GRAPHQL_URL, ctx.jar, buildForm(query, count, descriptor, cursor))
      .then(utils.parseAndCheckLogin(ctx, defaultFuncs))
      .then(function (res) {
        if (res && res.errors && res.errors.length) {
          var err = new Error(res.errors[0].message || "Music catalogue query failed");
          err.graphqlErrors = res.errors;
          throw err;
        }
        return parseResponse(res);
      });
  }

  function normalizeError(err) {
    if (err instanceof Error) return err;
    var message = err && (err.message || err.error || err.errorDescription || err.errorSummary);
    var wrapped = new Error(typeof message === "string" && message ? message : "Music search failed.");
    if (err && typeof err === "object") {
      for (var key in err) {
        if (Object.prototype.hasOwnProperty.call(err, key) && wrapped[key] === undefined) wrapped[key] = err[key];
      }
    }
    return wrapped;
  }

  return function searchMusic(query, options, callback) {
    var cb = callback;
    var opt = options;
    if (typeof opt === "function") {
      cb = opt;
      opt = {};
    }
    opt = opt || {};

    var resolveFunc, rejectFunc;
    var returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    if (typeof cb !== "function") {
      cb = function (err, data) {
        if (err) return rejectFunc(err);
        resolveFunc(data);
      };
    }

    var requested = Number(opt.limit != null ? opt.limit : opt.count);
    var count = Number.isFinite(requested) && requested > 0
      ? Math.min(Math.floor(requested), MAX_COUNT)
      : DEFAULT_COUNT;

    var text = query == null ? "" : String(query).trim();
    var descriptors = opt.docId
      ? [{
          friendlyName: opt.friendlyName || QUERIES[0].friendlyName,
          docId: String(opt.docId),
          product: opt.product || QUERIES[0].product
        }]
      : QUERIES;

    var attempt = 0;
    function next() {
      if (attempt >= descriptors.length) return cb(null, []);
      var descriptor = descriptors[attempt++];
      runQuery(text, count, descriptor, opt.cursor)
        .then(function (tracks) {
          // An empty connection means the doc_id no longer returns results —
          // try the next catalogue query rather than reporting "no songs".
          if (tracks.length) return cb(null, tracks);
          return next();
        })
        .catch(function (err) {
          // A hard failure on one query must not mask a working fallback; only
          // surface the error once every query has been tried.
          if (attempt >= descriptors.length) return cb(normalizeError(err));
          return next();
        });
    }
    next();

    return returnPromise;
  };
};
