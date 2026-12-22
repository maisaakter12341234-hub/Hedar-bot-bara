"use strict";

// Set a participant's nickname in a group thread. The legacy
// `messaging/save_thread_nickname/` endpoint is retired (404); the web client
// sends Lightspeed task label 44 instead.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function changeNickname(nickname, threadID, participantID, callback) {
    if (threadID == null || participantID == null) {
      const err = new Error("changeNickname: Missing required parameters (threadID, participantID)");
      if (typeof callback === "function") callback(err);
      return Promise.reject(err);
    }

    const promise = ls([{
      label: "44",
      payload: {
        thread_key: String(threadID),
        contact_id: String(participantID),
        nickname: nickname == null ? "" : String(nickname),
        sync_group: 1
      },
      queue_name: "thread_participant_nickname",
      task_id: 1
    }]);

    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
