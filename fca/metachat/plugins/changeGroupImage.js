"use strict";

// Change a group's photo. The legacy `messaging/set_thread_image/` endpoint is
// retired (404); the web client uploads the image then sends Lightspeed task
// label 37 with the returned image id.

const makeLs = require("../lsRequest");

module.exports = function (defaultFuncs, api, ctx) {
  const ls = makeLs(ctx);

  return function changeGroupImage(image, threadID, callback) {
    if (threadID == null) throw new Error("changeGroupImage: please pass a threadID as a second argument.");
    if (!image) {
      const err = new Error("changeGroupImage: please pass a readable stream as a first argument.");
      if (typeof callback === "function") callback(err);
      return Promise.reject(err);
    }

    const promise = api.uploadAttachment([image])
      .then(function (uploaded) {
        const md = (uploaded && uploaded[0]) || {};
        const imageId = md.image_id || md.imageId || Object.values(md)[0];
        if (!imageId) throw new Error("changeGroupImage: upload returned no image id");
        return ls([{
          label: "37",
          payload: { thread_key: String(threadID), image_id: String(imageId), sync_group: 1 },
          queue_name: "thread_image",
          task_id: 1
        }]);
      });

    if (typeof callback === "function") promise.then(() => callback(null), callback);
    return promise;
  };
};
