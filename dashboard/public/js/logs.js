(function () {
  "use strict";

  var autoScroll = true;

  function qs(id) { return document.getElementById(id); }

  function lineNode(line) {
    var row = document.createElement("div");
    row.className = "log-line " + (line.stream === "stderr" ? "stderr" : "stdout");
    var t = line.t ? new Date(line.t).toLocaleTimeString() : "";
    row.innerHTML = '<span class="t">' + ToshiroDash.escapeHtml(t) + "</span>" + ToshiroDash.escapeHtml(line.text);
    return row;
  }

  function append(line) {
    var box = qs("log-console");
    box.appendChild(lineNode(line));
    if (autoScroll) box.scrollTop = box.scrollHeight;
  }

  async function loadBacklog() {
    var box = qs("log-console");
    try {
      var data = await ToshiroDash.apiFetch("/api/logs/recent");
      box.innerHTML = "";
      (data.lines || []).forEach(function (line) { box.appendChild(lineNode(line)); });
      box.scrollTop = box.scrollHeight;
    } catch (e) {
      box.innerHTML = '<div class="empty-state">Could not load log backlog.</div>';
      ToshiroDash.showToast(e.message || "Failed to load logs", "error");
    }
  }

  function connectStream() {
    try {
      var es = new EventSource("/api/logs/stream");
      es.onmessage = function (ev) {
        try {
          append(JSON.parse(ev.data));
        } catch (e) { /* ignore malformed line */ }
      };
      es.onerror = function () { /* EventSource auto-reconnects */ };
    } catch (e) {
      ToshiroDash.showToast("Live log streaming is not supported in this browser.", "error");
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    var box = qs("log-console");

    qs("autoscroll-toggle").addEventListener("change", function (ev) {
      autoScroll = ev.target.checked;
      if (autoScroll) box.scrollTop = box.scrollHeight;
    });

    box.addEventListener("scroll", function () {
      var atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
      if (!atBottom && autoScroll) {
        autoScroll = false;
        qs("autoscroll-toggle").checked = false;
      }
    });

    qs("clear-btn").addEventListener("click", function () {
      box.innerHTML = "";
    });

    loadBacklog();
    connectStream();
  });
})();
