"use strict";

// Block/unblock a user. The legacy `messaging/block_messages/` endpoint is
// retired (404); the web client sends Lightspeed task label 334.
//
// user_block_action: 0 = unblock (messenger), 1 = block (messenger),
//                    2 = unblock (facebook),  3 = block (facebook).

const makeLs = require("../lsRequest");
const { getGUID } = require("../utils");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function changeBlockedStatus(userID, block, callback, type) {
    if (typeof callback === "string") {
      type = callback;
      callback = undefined;
    }
    type = type || "messenger";

    let action;
    if (type === "facebook") action = block ? 3 : 2;
    else action = block ? 1 : 0;

    const promise = ls([{
      label: "334",
      payload: { blockee_id: String(userID), request_id: getGUID(), user_block_action: action },
      queue_name: "native_sync_block",
      task_id: 1
    }], { versionId: "25393437286970779" });

    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
