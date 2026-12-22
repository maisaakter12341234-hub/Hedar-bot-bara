"use strict";

var utils = require("../utils");
var log = require("npmlog");

// The legacy `/ajax/mercury/threadlist_info.php` endpoint this plugin used to
// call was retired by Facebook and now answers 404 (with a non-JSON body that
// `parseAndCheckLogin` rejects). Keep the old call signature working by
// translating it onto the GraphQL-backed `api.getThreadList` instead.
module.exports = function (defaultFuncs, api, ctx) {
  return function getThreadList(start, end, type, callback) {
    if (utils.getType(callback) === "Undefined") {
      if (utils.getType(end) !== "Number") throw { error: "Please pass a number as a second argument." };
      else if (utils.getType(type) === "Function" || utils.getType(type) === "AsyncFunction") {
        callback = type;
        type = "inbox";
      }
      else if (utils.getType(type) !== "String") throw { error: "Please pass a String as a third argument. Your options are: inbox, pending, and archived" };
      else throw { error: "getThreadList: need callback" };
    }

    if (type === "archived") type = "action:archived";
    else if (type !== "inbox" && type !== "pending" && type !== "other") throw { error: "type can only be one of the following: inbox, pending, archived, other" };

    if (end <= start) end = start + 20;

    var limit = Math.max(1, end - start);
    var tag = type === "inbox" ? "INBOX" : (type === "pending" ? "PENDING" : type.toUpperCase());

    var resolveFunc = function () { };
    var rejectFunc = function () { };
    var returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });
    var cb = callback || function (err, data) {
      if (err) return rejectFunc(err);
      resolveFunc(data);
    };

    // The modern plugin pages with (limit, timestamp, tags) and has no offset,
    // so approximate `start` by walking whole pages.
    var collected = [];
    var pages = Math.max(1, Math.ceil(start / limit)) + 1;

    (function fetchPage(timestamp, remaining) {
      api.getThreadList(limit, timestamp, [tag], function (err, list) {
        if (err) {
          log.error("getThreadList", err);
          return cb(err);
        }
        list = list || [];
        collected = collected.concat(list);
        if (list.length === 0 || remaining <= 1 || collected.length >= end) {
          return cb(null, collected.slice(start, end));
        }
        var last = list[list.length - 1];
        fetchPage(last.timestamp || last.updatedTimestamp, remaining - 1);
      });
    })(null, pages);

    return returnPromise;
  };
};
