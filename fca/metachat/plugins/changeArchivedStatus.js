"use strict";

// Archive/unarchive thread(s). The legacy
// `ajax/mercury/change_archived_status.php` endpoint is retired (404); the web
// client sends Lightspeed task label 146 (remove_type 1 = archive, 0 = unarchive).

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function changeArchivedStatus(threadOrThreads, archive, callback) {
    const threads = Array.isArray(threadOrThreads) ? threadOrThreads : [threadOrThreads];
    const removeType = archive ? 1 : 0;
    const tasks = threads.map(function (id, i) {
      return {
        label: "146",
        payload: { thread_key: String(id), remove_type: removeType, sync_group: 1 },
        queue_name: String(id),
        task_id: i + 1
      };
    });

    const promise = ls(tasks);
    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
