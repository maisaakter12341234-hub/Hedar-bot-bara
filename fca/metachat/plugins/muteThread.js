"use strict";

// Mute/unmute a thread. The legacy `ajax/mercury/change_mute_thread.php`
// endpoint is retired (404); the web client sends Lightspeed task label 144.
//
// muteSeconds: -1 = permanent, 0 = unmute, 60 = one minute, 3600 = one hour.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function muteThread(threadID, muteSeconds, callback) {
    if (threadID == null) throw new Error("muteThread: please pass a threadID as a first argument.");
    if (typeof muteSeconds !== "number") throw new Error("muteThread: muteSeconds must be a number.");

    const expire = muteSeconds < 0 ? -1 : Date.now() + (muteSeconds * 1000);
    const promise = ls([{
      label: "144",
      payload: {
        thread_key: String(threadID),
        mailbox_type: 0,
        mute_expire_time_ms: expire,
        sync_group: 1
      },
      queue_name: String(threadID),
      task_id: 1
    }]);

    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
