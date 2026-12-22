"use strict";

var log = require("npmlog");

// The legacy `/ajax/mercury/thread_info.php` history endpoint this plugin used
// to call was retired by Facebook (it now 404s). Delegate to the
// GraphQL-backed `api.getThreadHistory` so the old name keeps working.
module.exports = function (defaultFuncs, api, ctx) {
  return function getThreadHistory(threadID, amount, timestamp, callback) {
    if (!callback) {
      return api.getThreadHistory(threadID, amount, timestamp);
    }
    try {
      api.getThreadHistory(threadID, amount, timestamp, callback);
    } catch (err) {
      log.error("getThreadHistory", err);
      return callback(err);
    }
  };
};
