"use strict";

const utils = require("../utils");
const log = require("npmlog");
const fs = require("fs");
const axios = require("axios");

// doc_id for ProfileCometProfilePictureSetMutation (RelayModern). Kept in sync
// with changeAvatar/changeAvt, which target the same mutation.
const SET_MUTATION_DOC_ID = "5066134240065849";

/**
 * Resolve the input image into a readable stream.
 * Accepts a readable stream, a local path / file:// URL, or an http(s) URL.
 */
async function toStream(image) {
  if (utils.isReadableStream(image)) return image;

  if (typeof image === "string" && image.length) {
    if (/^file:\/\//i.test(image)) {
      return fs.createReadStream(new URL(image));
    }
    if (/^https?:\/\//i.test(image)) {
      const res = await axios.get(image, { responseType: "stream", timeout: 60000 });
      return res.data;
    }
    // Treat anything else as a local path.
    return fs.createReadStream(image);
  }

  return null;
}

module.exports = function (defaultFuncs, api, ctx) {
  /**
   * Change the bot's own profile picture.
   *
   * @param {import("stream").Readable|string} image   readable stream, local path, or URL
   * @param {string}  [caption]     optional caption for the picture
   * @param {number}  [timestamp]   optional expiration timestamp (null = permanent)
   * @param {Function} [callback]   optional (err, data) callback
   * @returns {Promise} resolves with `true` on success
   */
  return function setProfilePicture(image, caption, timestamp, callback) {
    let resolveFunc = function () { };
    let rejectFunc = function () { };
    const returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    if (!timestamp && utils.getType(caption) === "Number") {
      timestamp = caption;
      caption = "";
    }
    if (
      !timestamp &&
      !callback &&
      (utils.getType(caption) === "Function" || utils.getType(caption) === "AsyncFunction")
    ) {
      callback = caption;
      caption = "";
      timestamp = null;
    }

    if (!callback) {
      callback = function (err, data) {
        if (err) return rejectFunc(err);
        resolveFunc(data);
      };
    }

    (async function () {
      const stream = await toStream(image);
      if (!stream) {
        throw {
          error: "Image must be a readable stream, a local path, or an http(s) URL.",
        };
      }

      // 1) Upload the image to the profile picture endpoint.
      const uploadForm = {
        profile_id: ctx.userID,
        photo_source: 57,
        av: ctx.userID,
        file: stream,
      };
      const uploadRes = await defaultFuncs
        .postFormData("https://www.facebook.com/profile/picture/upload/", ctx.jar, uploadForm, {})
        .then(utils.parseAndCheckLogin(ctx, defaultFuncs));

      if (uploadRes.error || uploadRes.errors || !uploadRes.payload) {
        throw uploadRes.error ? uploadRes : { error: "Upload failed", res: uploadRes };
      }
      const photoID = uploadRes.payload.fbid;
      if (!photoID) throw { error: "Upload returned no photo id", res: uploadRes };

      // 2) Point the profile at the freshly uploaded photo.
      const form = {
        av: ctx.userID,
        fb_api_req_friendly_name: "ProfileCometProfilePictureSetMutation",
        fb_api_caller_class: "RelayModern",
        doc_id: SET_MUTATION_DOC_ID,
        variables: JSON.stringify({
          input: {
            caption: caption || "",
            existing_photo_id: photoID,
            expiration_time: timestamp || null,
            profile_id: ctx.userID,
            profile_pic_method: "EXISTING",
            profile_pic_source: "TIMELINE",
            scaled_crop_rect: { height: 1, width: 1, x: 0, y: 0 },
            skip_cropping: true,
            actor_id: ctx.userID,
            client_mutation_id: Math.round(Math.random() * 19).toString(),
          },
          isPage: false,
          isProfile: true,
          scale: 3,
        }),
      };

      const resData = await defaultFuncs
        .post("https://www.facebook.com/api/graphql/", ctx.jar, form)
        .then(utils.parseAndCheckLogin(ctx, defaultFuncs));

      if (resData.errors) throw resData;
      return true;
    })()
      .then(function () { callback(null, true); })
      .catch(function (err) {
        log.error("setProfilePicture", err && (err.error || err.message) ? (err.error || err.message) : err);
        return callback(err);
      });

    return returnPromise;
  };
};
