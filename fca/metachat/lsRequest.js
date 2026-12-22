"use strict";

// Shared Lightspeed (/ls_req) helper.
//
// Facebook has retired the legacy `ajax/mercury/*` and `messaging/*` HTTP
// endpoints that most FCA plugins used to call — they now answer 404 (or a
// non-JSON body) and `parseAndCheckLogin` throws. Every thread mutation the
// Messenger web client performs today goes through the MQTT Lightspeed task
// queue instead, so the plugins build a task batch and publish it here.
//
// A successful publish only proves the frame reached the broker; the server
// reports the actual outcome on /ls_resp. Unlike sendMessage (which treats a
// missing ack as success so a plain text send is never retried), mutations must
// surface a real failure, so this helper resolves on the matching /ls_resp and
// rejects when the response carries a `markOptimisticMessageFailed` step.

module.exports = function (ctx) {
  // request_id must be unique across every plugin sharing this client: each
  // /ls_resp is matched back to its request by id alone, so a per-plugin
  // counter would let one plugin's ack satisfy another's wait. Start well above
  // sendMessage/bumpMessage's `100 + random(900)` range so those can't collide.
  function nextRequestId() {
    ctx._lsReqCounter = (ctx._lsReqCounter || 1000000) + 1;
    return ctx._lsReqCounter;
  }

  function extractIds(payload) {
    var messageID = null;
    var threadID = null;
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

  function findFailure(payload) {
    var failure = null;
    function walk(node) {
      if (!Array.isArray(node) || failure) return;
      if (node[0] === 5 && node[1] === "markOptimisticMessageFailed") {
        failure = String(node[3] || "Lightspeed task failed");
        return;
      }
      // Some tasks report failure through updateSubscriptErrorMessage
      // instead of markOptimisticMessageFailed.
      if (node[0] === 5 && node[1] === "updateSubscriptErrorMessage" && typeof node[3] === "string" && node[3]) {
        failure = node[3];
        return;
      }
      for (var i = 0; i < node.length; i++) walk(node[i]);
    }
    try { walk(payload && payload.step); } catch (_) { }
    return failure;
  }

  // tasks: [{ label, payload (object), queue_name, task_id? }]
  // options: { appId, versionId, ackWindow, requestId, dataTraceId }
  return function publishLs(tasks, options) {
    options = options || {};
    var mqttClient = ctx.mqttClient || global.mqttClient;
    if (!mqttClient) return Promise.reject(new Error("Not connected to MQTT"));

    if (!Array.isArray(tasks)) tasks = [tasks];
    var requestId = options.requestId != null ? options.requestId : nextRequestId();
    var ackWindow = options.ackWindow || 2500;

    var inner = {
      tasks: tasks.map(function (t, i) {
        var task = {
          failure_count: null,
          label: String(t.label),
          payload: JSON.stringify(t.payload),
          queue_name: String(t.queue_name),
          task_id: t.task_id != null ? t.task_id : (i + 1)
        };
        // Capture-based tasks carry a per-task trace context and
        // data_trace_id; pass them through when present.
        if (t.context) task.context = t.context;
        if (t.data_trace_id) task.data_trace_id = t.data_trace_id;
        return task;
      }),
      epoch_id: (BigInt(Date.now()) << 22n).toString(),
      version_id: options.versionId || "8798795233522156"
    };
    if (options.dataTraceId !== false) {
      inner.data_trace_id = "#" + Buffer.from(String(Math.random())).toString("base64").replace(/=+$/, "");
    }

    var body = {
      app_id: options.appId || "2220391788200892",
      payload: JSON.stringify(inner),
      request_id: requestId,
      type: 3
    };

    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = null;
      var publishTimer = null;

      function cleanup() {
        if (timer) clearTimeout(timer);
        if (publishTimer) clearTimeout(publishTimer);
        mqttClient.removeListener("message", onMessage);
      }

      function onMessage(topic, message) {
        if (topic !== "/ls_resp") return;
        var data, payload;
        try {
          data = JSON.parse(message.toString());
          if (String(data.request_id) !== String(requestId)) return;
          payload = data.payload ? JSON.parse(data.payload) : {};
        } catch (_) {
          return;
        }
        var failure = findFailure(payload);
        settled = true;
        cleanup();
        if (failure) {
          var err = new Error(failure);
          err.lsFailure = true;
          err.response = payload;
          return reject(err);
        }
        var ids = extractIds(payload);
        resolve({ threadID: ids.threadID, messageID: ids.messageID, acked: true, response: payload });
      }

      mqttClient.on("message", onMessage);
      // mqtt.js only invokes the publish callback once the packet is
      // written/PUBACKed; on a half-dead socket it may never fire, and since
      // the ack timer below is only armed inside that callback, the promise
      // would hang forever and the /ls_resp listener would leak. Bound the
      // publish itself, and guard against a synchronous throw (ended client)
      // escaping with the listener still attached.
      publishTimer = setTimeout(function () {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("Timed out waiting for MQTT publish of /ls_req (request_id " + requestId + ")"));
      }, 10000);
      try {
        mqttClient.publish("/ls_req", JSON.stringify(body), { qos: 1 }, function (err) {
          if (publishTimer) { clearTimeout(publishTimer); publishTimer = null; }
          if (settled) return;
          if (err) {
            settled = true;
            cleanup();
            return reject(err);
          }
          // Publish succeeded but no ack arrived in the window: the task was
          // accepted on the wire. Report unacked rather than failing so callers
          // can decide (sendMessage-style) how strict to be.
          timer = setTimeout(function () {
            settled = true;
            cleanup();
            resolve({ threadID: null, messageID: null, acked: false });
          }, ackWindow);
        });
      } catch (publishErr) {
        if (settled) return;
        settled = true;
        cleanup();
        reject(publishErr);
      }
    });
  };
};
