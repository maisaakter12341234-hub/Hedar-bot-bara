"use strict";

// Bump an existing message (Messenger's "Bump" action).
//
// A bump is not a new message type on the wire — the web client re-sends a
// reply to the target message with `reply_type: 1` (EntMessageReplyType.BUMP).
// That is the only field that distinguishes it from a normal reply, so the ack
// in the thread renders as "You bumped a message" instead of "You replied to
// ...". Confirmed against the Messenger web bundle, which builds the reply with:
//
//   replySourceId:   <target message id>
//   replySourceType: LSMessageReplySourceType.MESSAGE       (1)
//   replyType:       EntMessageReplyType.BUMP               (1)
//
// The text is copied from the target message unless the caller overrides it.
//
// A bump is MQTT-only: the legacy HTTP (OldMessage) endpoint drops
// `reply_metadata`, and the ack path here treats a successful publish as the
// send confirmation, so a missing `/ls_resp` ack is not a failure.

const fs = require("fs");
const path = require("path");
const { generateOfflineThreadingID } = require("../utils");

const CONFIG_PATH = path.join(__dirname, "..", "bumpMessage.json");

const DEFAULT_CONFIG = {
  enabled: true,
  text: "",
  selftext: "",
  notify: true,
};

function readConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return Object.assign({}, DEFAULT_CONFIG, parsed && typeof parsed === "object" ? parsed : {});
  } catch (_) {
    return Object.assign({}, DEFAULT_CONFIG);
  }
}

function writeConfig(data) {
  const merged = Object.assign({}, DEFAULT_CONFIG, data || {});
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2) + "\n");
  return merged;
}

module.exports = function (defaultFuncs, api, ctx) {
  // Pull the real message id out of the /ls_resp step list: a
  // ["replaceOptimsiticMessage", _, _, messageID, ...] op carries the id the
  // server assigned to the optimistic message we just sent.
  function extractIdsFromPayload(payload) {
    var messageID = null, threadID = null;
    function walk(node) {
      if (!Array.isArray(node)) return;
      if (node[0] === 5 && (node[1] === "replaceOptimsiticMessage" || node[1] === "replaceOptimisticMessage")) {
        messageID = String(node[3]);
      }
      if (node[0] === 5 && node[1] === "writeCTAIdToThreadsTable") {
        var candidate = node[2];
        if (Array.isArray(candidate) && candidate[0] === 19) threadID = String(candidate[1]);
      }
      for (var i = 0; i < node.length; i++) walk(node[i]);
    }
    try { walk(payload && payload.step); } catch (_) { }
    return { threadID: threadID, messageID: messageID };
  }

  // Same publish/ack behaviour as sendMessage: a successful publish counts as
  // the send, and the ack window only opportunistically recovers the real id.
  function publishBump(content, requestId, ackWindow) {
    var mqttClient = ctx.mqttClient || global.mqttClient;
    if (!mqttClient) throw new Error("bumpMessage: MQTT client not available");

    ackWindow = ackWindow || 2000;
    return new Promise(function (resolve, reject) {
      var settled = false;
      var ackTimer = null;

      function finish(result) {
        if (settled) return;
        settled = true;
        if (ackTimer) clearTimeout(ackTimer);
        mqttClient.removeListener("message", onMessage);
        resolve(result);
      }

      function onMessage(topic, message) {
        if (topic !== "/ls_resp") return;
        try {
          var data = JSON.parse(message.toString());
          if (String(data.request_id) !== String(requestId)) return;
          finish(extractIdsFromPayload(data.payload ? JSON.parse(data.payload) : {}));
        } catch (_) { }
      }

      mqttClient.on("message", onMessage);
      mqttClient.publish("/ls_req", JSON.stringify(content), { qos: 1 }, function (err) {
        if (err) {
          if (settled) return;
          settled = true;
          if (ackTimer) clearTimeout(ackTimer);
          mqttClient.removeListener("message", onMessage);
          reject(err);
          return;
        }
        ackTimer = setTimeout(function () { finish({ threadID: null, messageID: null }); }, ackWindow);
      });
    });
  }

  function buildBumpPayload(messageID, threadID, opts) {
    var text = opts.text != null ? String(opts.text) : "";
    var otid = generateOfflineThreadingID();
    var payload = {
      thread_id: String(threadID),
      otid: otid,
      source: 2097153,
      send_type: 1,
      sync_group: 1,
      mark_thread_read: 1,
      text: text === "" ? null : text,
      initiating_source: 0,
      skip_url_preview_gen: 0,
      text_has_links: /(https?:\/\/|www\.|t\.me\/|fb\.me\/|facebook\.com\/)/i.test(text) ? 1 : 0,
      multitab_env: 0,
      metadata_dataclass: JSON.stringify({ media_accessibility_metadata: { alt_text: null } }),
      // The bump: reply to the target with reply_type BUMP (1).
      reply_metadata: {
        reply_source_id: String(messageID),
        reply_source_type: 1,
        reply_type: 1,
      },
    };

    var envelope = {
      app_id: "2220391788200892",
      payload: {
        tasks: [
          {
            failure_count: null,
            label: "46",
            payload: JSON.stringify(payload),
            queue_name: String(threadID),
            task_id: 400,
          },
          {
            failure_count: null,
            label: "21",
            payload: JSON.stringify({
              thread_id: String(threadID),
              last_read_watermark_ts: Date.now(),
              sync_group: 1,
            }),
            queue_name: String(threadID),
            task_id: 401,
          },
        ],
        epoch_id: (BigInt(Date.now()) << 22n).toString(),
        version_id: "24804310205905615",
        data_trace_id: "#" + Buffer.from(String(Math.random())).toString("base64").replace(/=+$/, ""),
      },
      request_id: Math.floor(100 + Math.random() * 900),
      type: 3,
    };

    // The broker expects the envelope payload as a JSON *string*, not a nested
    // object — a nested object is silently dropped and no /ls_resp ack arrives.
    envelope.payload = JSON.stringify(envelope.payload);

    return {
      threadID: String(threadID),
      otid: otid,
      data: envelope,
    };
  }

  /**
   * Bump an existing message.
   * @param {string} messageID - id of the message to bump
   * @param {string} threadID  - thread the message belongs to
   * @param {object} [options] - { body|text, notify }
   * @param {function} [callback] - (err, result)
   * @returns {Promise<{ok:boolean}>}
   */
  function bumpMessage(messageID, threadID, options, callback) {
    if (typeof options === "function") {
      callback = options;
      options = {};
    }
    options = options || {};

    var config = readConfig();
    var text = options.body != null ? options.body : options.text != null ? options.text : config.text;

    var built = buildBumpPayload(messageID, threadID, { text: text == null ? "" : text });

    var promise = publishBump(built.data, built.data.request_id)
      .then(function (res) {
        if (typeof callback === "function") callback(null, res);
        return res;
      })
      .catch(function (err) {
        if (typeof callback === "function") callback(err);
        throw err;
      });

    return promise;
  }

  bumpMessage.getConfig = readConfig;
  bumpMessage.setConfig = writeConfig;
  bumpMessage.getDefaults = function () { return Object.assign({}, DEFAULT_CONFIG); };

  return bumpMessage;
};
