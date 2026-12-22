"use strict";

// Unsend a message. The legacy `messaging/unsend_message/` endpoint is retired
// (404); non-E2EE unsends now go through the Lightspeed deleteMessage task.
// E2EE unsends still route through the E2EE bridge.

module.exports = function (defaultFuncs, api, ctx) {
  return function unsendMessage(messageID, callback) {
    var promise;

    // ── unsendMessageE2EE: route E2EE unsend through the bridge ─────────────
    if (ctx.globalOptions && ctx.globalOptions.enableE2EE) {
      var _e2eeMod = require("../e2ee/e2ee");
      var _jid = global._e2eeMessageMap && global._e2eeMessageMap.get(String(messageID));
      if (!_jid && global._e2eePendingUnsendJid) {
        var _pjid = global._e2eePendingUnsendJid[String(messageID)];
        if (_pjid) {
          _jid = _pjid;
          delete global._e2eePendingUnsendJid[String(messageID)];
        }
      }
      if (_jid && _e2eeMod.isE2EEChatJid(_jid)) {
        promise = _e2eeMod.createBridge(ctx).unsendMessage(_jid, messageID);
        if (typeof callback === "function") promise.then(function (r) { callback(null, r); }, callback);
        return promise;
      }
    }
    // ── end unsendMessageE2EE ─────────────────────────────────────────────────

    promise = api.deleteMessage([messageID]);
    if (typeof callback === "function") promise.then(function () { callback(null); }, callback);
    return promise;
  };
};
