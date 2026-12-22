"use strict";

// Rename a group thread. The legacy `messaging/set_thread_name/` endpoint is
// retired (404); the web client sends Lightspeed task label 32 instead.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function setTitle(newTitle, threadID, callback) {
    if (threadID == null) throw new Error("setTitle: please pass a threadID as a second argument.");

    const promise = ls([{
      label: "32",
      payload: { thread_key: String(threadID), thread_name: String(newTitle), sync_group: 1 },
      queue_name: String(threadID),
      task_id: 1
    }]);

    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
