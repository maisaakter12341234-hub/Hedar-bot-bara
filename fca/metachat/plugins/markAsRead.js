"use strict";

// Mark a thread read/unread. Uses the Lightspeed ThreadMarkRead task (label 21)
// the Messenger web client sends; the old `/mark_thread` MQTT topic is not part
// of the modern listener's topic set and silently did nothing.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return async function markAsRead(threadID, read, callback) {
    if (typeof read === "function") {
      callback = read;
      read = true;
    }
    if (read === undefined) read = true;
    if (typeof callback !== "function") callback = () => { };

    try {
      const res = await ls([{
        label: "21",
        payload: {
          thread_id: String(threadID),
          last_read_watermark_ts: Date.now(),
          sync_group: 1
        },
        queue_name: String(threadID),
        task_id: 1
      }]);
      callback(null, res);
      return res;
    } catch (e) {
      callback(e);
      return e;
    }
  };
};
