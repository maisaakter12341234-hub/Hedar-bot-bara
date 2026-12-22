"use strict";

// Mark the whole inbox read. The legacy
// `ajax/mercury/mark_folder_as_read.php` endpoint is retired (404); the web
// client marks each thread read over MQTT, so this walks the inbox.

module.exports = function (defaultFuncs, api, ctx) {
  return function markAsReadAll(callback) {
    const promise = api.getThreadList(50, null, ["INBOX"])
      .then(function (threads) {
        return Promise.all(threads.map(function (t) {
          return api.markAsRead(t.threadID, true).catch(function () { });
        }));
      });

    if (typeof callback === "function") promise.then(function () { callback(null); }, callback);
    return promise;
  };
};
