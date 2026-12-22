"use strict";

// Accept or decline a message request. The legacy
// `ajax/mercury/move_thread.php` endpoint is retired (404); the web client
// sends Lightspeed task label 66 to accept and task label 146 to decline.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function handleMessageRequest(threadID, accept, callback) {
    if (threadID == null) throw new Error("handleMessageRequest: please pass a threadID as a first argument.");

    const task = accept
      ? { label: "66", payload: { thread_key: String(threadID), sync_group: 1, ig_folder: null }, queue_name: "message_request", task_id: 1 }
      : { label: "146", payload: { thread_key: String(threadID), remove_type: 1, sync_group: 1 }, queue_name: String(threadID), task_id: 1 };

    const promise = ls([task]);
    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
