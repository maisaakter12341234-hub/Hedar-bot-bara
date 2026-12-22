"use strict";

// Grant/revoke group admin. The legacy `messaging/save_admins/` endpoint is
// retired (404); the web client sends Lightspeed task label 25 (one task per
// participant) instead.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function changeAdminStatus(threadID, adminIDs, adminStatus, callback) {
    if (typeof threadID !== "string") throw new Error("changeAdminStatus: threadID must be a string");
    if (typeof adminIDs === "string") adminIDs = [adminIDs];
    if (!Array.isArray(adminIDs)) throw new Error("changeAdminStatus: adminIDs must be an array or string");
    if (typeof adminStatus !== "boolean") throw new Error("changeAdminStatus: adminStatus must be a boolean");

    const isAdmin = adminStatus ? 1 : 0;
    const tasks = adminIDs.map(function (id, i) {
      return {
        label: "25",
        payload: { thread_key: String(threadID), contact_id: String(id), is_admin: isAdmin },
        queue_name: "admin_status",
        task_id: i + 1
      };
    });

    const promise = ls(tasks);
    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
