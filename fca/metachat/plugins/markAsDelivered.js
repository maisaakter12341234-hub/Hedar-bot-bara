"use strict";

// Delivery receipts are sent automatically over the MQTT connection as soon as
// a message reaches the client, so there is no standalone endpoint to call any
// more (the legacy `ajax/mercury/delivery_receipts.php` now 404s). This keeps
// the API surface working by resolving immediately.

module.exports = function (defaultFuncs, api, ctx) {
  return function markAsDelivered(threadID, messageID, callback) {
    const promise = Promise.resolve();
    if (typeof callback === "function") promise.then(function () { callback(null); }, callback);
    return promise;
  };
};
