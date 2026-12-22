"use strict";

// Add participant(s) to a group. The legacy `messaging/send/` log-message
// endpoint is retired (404); the web client sends Lightspeed task label 23.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function addUserToGroup(userID, threadID, callback) {
    if (threadID == null) throw new Error("addUserToGroup: please pass a threadID as a second argument.");
    if (typeof threadID !== "number" && typeof threadID !== "string") {
      throw new Error("addUserToGroup: ThreadID should be of type Number or String.");
    }
    if (!Array.isArray(userID)) userID = [userID];

    const promise = ls([{
      label: "23",
      payload: {
        thread_key: String(threadID),
        contact_ids: userID.map(String),
        sync_group: 1
      },
      queue_name: String(threadID),
      task_id: 1
    }], { versionId: "24502707779384158" });

    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
