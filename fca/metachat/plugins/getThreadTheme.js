"use strict";

var utils = require("../utils");
var log = require("npmlog");

// `MWPThreadThemeProviderQuery` (doc_id 9734829906576883) now returns
// `{ messenger_thread_theme: null }` for every theme id, so the old lookup no
// longer produces data. The thread's own theme is still available on
// `getThreadInfo` (`threadTheme`), and the static theme catalog lives in
// `threadColors`. This resolves an identifier either way:
//   - a thread id -> that thread's live theme (gradient colors, emoji, ...)
//   - a theme id  -> its catalog name (and live colors if a thread uses it)
module.exports = function (defaultFuncs, api, ctx) {
  return function getThreadTheme(identifier, callback) {
    var resolveFunc = function () { };
    var rejectFunc = function () { };
    var returnPromise = new Promise(function (resolve, reject) {
      resolveFunc = resolve;
      rejectFunc = reject;
    });

    if (!callback) {
      callback = function (err, data) {
        if (err) return rejectFunc(err);
        resolveFunc(data);
      };
    }

    if (!identifier) {
      return callback({ error: "themeID is required" });
    }

    var id = String(identifier);
    var colors = require("./threadColors")(defaultFuncs, api, ctx);
    var nameForThemeId = null;
    Object.keys(colors).forEach(function (k) {
      if (String(colors[k]) === id) nameForThemeId = k;
    });

    var finish = function (themeObj, threadInfo) {
      var theme = themeObj || {};
      var resolved = {
        id: id,
        name: nameForThemeId || theme.accessibility_label || theme.name || null,
        description: theme.description || null,
        colors: theme.gradient_colors || (theme.fallback_color ? [theme.fallback_color] : []),
        backgroundImage: theme.background_asset && theme.background_asset.image ? theme.background_asset.image.uri : null,
        emoji: threadInfo ? threadInfo.emoji : null,
        isDefault: !theme.id
      };
      return callback(null, resolved);
    };

    // Try to read it straight off a thread (works when `identifier` is a thread id).
    api.getThreadInfo(id, function (err, info) {
      if (!err && info && info.threadTheme) {
        return finish(info.threadTheme, info);
      }
      // Otherwise fall back to the catalog name for a theme id.
      if (nameForThemeId) {
        return finish(null, null);
      }
      return callback({ error: "No theme data found for `" + id + "`" });
    });

    return returnPromise;
  };
};
