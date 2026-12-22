"use strict";

// Delete thread(s) from your inbox. The legacy
// `ajax/mercury/delete_thread.php` endpoint is retired (404); the web client
// sends Lightspeed task label 146 per thread (remove_type 1 = delete).

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function deleteThread(threadOrThreads, callback) {
    const threads = Array.isArray(threadOrThreads) ? threadOrThreads : [threadOrThreads];
    const tasks = threads.map(function (id, i) {
      return {
        label: "146",
        payload: { thread_key: String(id), remove_type: 1, sync_group: 1 },
        queue_name: String(id),
        task_id: i + 1
      };
    });

    const promise = ls(tasks);
    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
