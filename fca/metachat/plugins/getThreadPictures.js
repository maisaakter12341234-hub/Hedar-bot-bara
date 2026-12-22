"use strict";

var utils = require("../utils");
var log = require("npmlog");

// The legacy `/ajax/messaging/attachments/sharedphotos.php` endpoint this
// plugin used to call was retired by Facebook (it now 404s). The photos are
// still reachable, just through the thread's message history, so this walks
// `api.getThreadHistory` and collects every photo attachment. Same signature
// and result shape (an array of image objects with `uri` / `width` / `height`)
// as before.
module.exports = function (defaultFuncs, api, ctx) {
  return function getThreadPictures(threadID, offset, limit, callback) {
    var resolveFunc = function () { };
    var rejectFunc = function () { };
    var returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    if (!callback) {
      callback = function (err, data) {
        if (err) return rejectFunc(err);
        resolveFunc(data);
      };
    }

    offset = Number(offset) || 0;
    limit = Number(limit) || 0;
    if (limit <= 0) limit = 20;

    // Scan a bounded number of history pages (newest first). A single page is
    // rarely enough to find `limit` photos in a chatty thread, so keep paging
    // until we have enough or the history runs out.
    var MAX_PAGES = 10;
    var PAGE = 100;
    var collected = [];
    var seen = {};

    var addAttachments = function (messages) {
      (messages || []).forEach(function (m) {
        if (!m || !Array.isArray(m.attachments)) return;
        m.attachments.forEach(function (att) {
          if (!att || att.type !== "photo") return;
          var uri = att.url || att.previewUrl || (att.mercury && att.mercury.metadata && att.mercury.metadata.url);
          if (!uri) return;
          var id = att.ID || att.fbid || uri;
          if (seen[id]) return;
          seen[id] = true;
          collected.push({
            uri: uri,
            width: att.width || (att.mercury && att.mercury.metadata && att.mercury.metadata.original_dimensions && att.mercury.metadata.original_dimensions.x) || null,
            height: att.height || (att.mercury && att.mercury.metadata && att.mercury.metadata.original_dimensions && att.mercury.metadata.original_dimensions.y) || null,
            ID: att.ID || att.fbid || null
          });
        });
      });
    };

    (function page(timestamp, pagesLeft) {
      api.getThreadHistory(threadID, PAGE, timestamp, function (err, history) {
        if (err) {
          log.error("getThreadPictures", err);
          // Return whatever we managed to collect rather than failing outright.
          if (collected.length > 0) return callback(null, collected.slice(offset, offset + limit));
          return callback(err);
        }
        history = Array.isArray(history) ? history : [];
        addAttachments(history);
        if (history.length === 0 || pagesLeft <= 1 || collected.length >= offset + limit) {
          return callback(null, collected.slice(offset, offset + limit));
        }
        var oldest = history[0];
        page(oldest.timestamp, pagesLeft - 1);
      });
    })(undefined, MAX_PAGES);

    return returnPromise;
  };
};
