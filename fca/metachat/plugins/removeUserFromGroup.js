"use strict";

// Remove a participant from a group. The legacy
// `chat/remove_participants` endpoint is retired (404); the web client sends
// Lightspeed task label 140.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function removeUserFromGroup(userID, threadID, callback) {
    if (threadID == null) throw new Error("removeUserFromGroup: please pass a threadID as a second argument.");
    if (typeof threadID !== "number" && typeof threadID !== "string") {
      throw new Error("removeUserFromGroup: threadID should be of type Number or String.");
    }
    if (typeof userID !== "number" && typeof userID !== "string") {
      throw new Error("removeUserFromGroup: userID should be of type Number or String.");
    }

    const promise = ls([{
      label: "140",
      payload: { thread_id: String(threadID), contact_id: String(userID), sync_group: 1 },
      queue_name: "remove_participant_v2",
      task_id: 1
    }]);

    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
