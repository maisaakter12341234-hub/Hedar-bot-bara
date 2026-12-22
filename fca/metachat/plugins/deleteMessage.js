"use strict";

// Unsend message(s) for everyone. The legacy
// `ajax/mercury/delete_messages.php` endpoint is retired (404); the web client
// sends Lightspeed task label 33 per message.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function deleteMessage(messageOrMessages, callback) {
    const messages = Array.isArray(messageOrMessages) ? messageOrMessages : [messageOrMessages];
    const tasks = messages.map(function (id, i) {
      return {
        label: "33",
        payload: { message_id: String(id) },
        queue_name: "unsend_message",
        task_id: i + 1
      };
    });

    const promise = ls(tasks);
    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
