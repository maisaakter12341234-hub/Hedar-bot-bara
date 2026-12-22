"use strict";

// Set a thread's quick reaction emoji. The legacy
// `messaging/save_thread_emoji/` endpoint is retired (404); the web client
// sends Lightspeed task label 100003 instead.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function changeThreadEmoji(emoji, threadID, callback) {
    if (threadID == null) throw new Error("changeThreadEmoji: please pass a threadID as a second argument.");

    const promise = ls([{
      label: "100003",
      payload: {
        thread_key: String(threadID),
        custom_emoji: emoji == null ? null : String(emoji),
        avatar_sticker_instruction_key_id: null,
        sync_group: 1
      },
      queue_name: "thread_quick_reaction",
      task_id: 1
    }]);

    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
