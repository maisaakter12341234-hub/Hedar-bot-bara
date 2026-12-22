"use strict";

var utils = require("../utils");
var log = require("npmlog");

// The legacy `/ajax/mercury/search_threads.php` endpoint this plugin used to
// call was retired by Facebook and now answers 404 for every account. The
// modern Messenger web client searches through a persisted GraphQL query whose
// doc_id changes constantly, so instead this searches the threads the account
// can actually see (inbox / pending / archived) and falls back to the friend
// list. Same signature and same `formatThread`-shaped results as before.
module.exports = function (defaultFuncs, api, ctx) {
  return function searchForThread(name, callback) {
    var resolveFunc = function () { };
    var rejectFunc = function () { };
    var returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    if (!callback) {
      callback = function (err, threads) {
        if (err) return rejectFunc(err);
        resolveFunc(threads);
      };
    }

    if (utils.getType(name) !== "String" || !name.trim()) {
      return callback({ error: "searchForThread: a search string is required" });
    }
    var needle = name.trim().toLowerCase();

    var results = [];
    var seen = {};
    var add = function (t) {
      if (!t) return;
      var key = t.threadID || t.userID || t.id;
      if (key && seen[key]) return;
      if (key) seen[key] = true;
      results.push(t);
    };

    var tags = ["INBOX", "PENDING", "ARCHIVED"];
    var done = 0;
    var nextTag = function () {
      if (done >= tags.length) return finish();
      api.getThreadList(50, null, [tags[done++]], function (err, list) {
        if (!err && Array.isArray(list)) {
          list.forEach(function (t) {
            var nm = (t.name || "").toLowerCase();
            if (nm && nm.indexOf(needle) !== -1) add(t);
          });
        }
        nextTag();
      });
    };

    var finish = function () {
      // Friends are not threads, but the old endpoint returned people too.
      api.getFriendsList(function (err, friends) {
        if (!err && Array.isArray(friends)) {
          friends.forEach(function (f) {
            var nm = (f.fullName || f.name || "").toLowerCase();
            if (nm && nm.indexOf(needle) !== -1) {
              add({
                threadID: f.userID,
                userID: f.userID,
                name: f.fullName || f.name,
                isGroup: false,
                imageSrc: f.profilePicture || null
              });
            }
          });
        }
        if (results.length === 0) {
          return callback({ error: "Could not find thread `" + name + "`." });
        }
        return callback(null, results);
      });
    };

    try {
      nextTag();
    } catch (err) {
      log.error("searchForThread", err);
      return callback(err);
    }

    return returnPromise;
  };
};
