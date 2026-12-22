"use strict";

var log = require("npmlog");

// The legacy `/ajax/mercury/thread_info.php` endpoint this plugin used to call
// was retired by Facebook (it now 404s). Delegate to the GraphQL-backed
// `api.getThreadInfo` so callers using the old name keep working.
module.exports = function (defaultFuncs, api, ctx) {
  return function getThreadInfo(threadID, callback) {
    if (!callback) {
      return api.getThreadInfo(threadID);
    }
    try {
      api.getThreadInfo(threadID, callback);
    } catch (err) {
      log.error("getThreadInfo", err);
      return callback(err);
    }
  };
};
