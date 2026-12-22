"use strict";

// Mark everything seen up to a timestamp. The legacy
// `ajax/mercury/mark_seen.php` endpoint is retired (404); the web client marks
// each thread read over MQTT, which is what markAsRead does.

module.exports = function (defaultFuncs, api, ctx) {
  return function markAsSeen(seenTimestamp, callback) {
    if (typeof seenTimestamp === "function") {
      callback = seenTimestamp;
      seenTimestamp = Date.now();
    }

    const promise = api.getThreadList(20, null, ["INBOX"])
      .then(function (threads) {
        return Promise.all(threads.map(function (t) {
          return api.markAsRead(t.threadID, true).catch(function () { });
        }));
      });

    if (typeof callback === "function") promise.then(function () { callback(null); }, callback);
    return promise;
  };
};
