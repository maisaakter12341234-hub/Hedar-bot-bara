(function () {
  "use strict";

  var POLL_MS = 5000;
  var pollTimer = null;
  var running = false;

  function setButtons() {
    document.getElementById("start-btn").disabled = running;
    document.getElementById("stop-btn").disabled = !running;
  }

  function renderStatus(data) {
    running = !!data.running;
    var pill = document.getElementById("status-pill");
    var text = document.getElementById("status-text");
    pill.classList.toggle("off", !running);
    text.textContent = running ? "Running" : "Stopped";

    document.getElementById("s-botname").textContent = data.botName || "-";
    document.getElementById("s-prefix").textContent = data.prefix || "-";
    document.getElementById("s-node").textContent = data.nodeVersion || "-";
    document.getElementById("s-fca").textContent = data.fcaVersion || "-";
    document.getElementById("s-uptime").textContent = ToshiroDash.formatUptime(data.uptime);
    document.getElementById("s-threads").textContent = data.totalThreads != null ? data.totalThreads : "-";
    document.getElementById("s-users").textContent = data.totalUsers != null ? data.totalUsers : "-";
    setButtons();
  }

  async function loadStatus() {
    try {
      var data = await ToshiroDash.apiFetch("/api/system/status");
      renderStatus(data);
    } catch (e) {
      ToshiroDash.showToast(e.message || "Failed to load status", "error");
    }
  }

  function appendActivityLine(line) {
    var box = document.getElementById("activity-console");
    var empty = box.querySelector(".empty-state");
    if (empty) empty.remove();
    var row = document.createElement("div");
    row.className = "log-line " + (line.stream === "stderr" ? "stderr" : "stdout");
    var t = line.t ? new Date(line.t).toLocaleTimeString() : "";
    row.innerHTML = '<span class="t">' + ToshiroDash.escapeHtml(t) + "</span>" + ToshiroDash.escapeHtml(line.text);
    box.appendChild(row);
    while (box.children.length > 15) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }

  async function loadRecentActivity() {
    try {
      var data = await ToshiroDash.apiFetch("/api/logs/recent");
      var box = document.getElementById("activity-console");
      box.innerHTML = "";
      var lines = (data.lines || []).slice(-15);
      if (!lines.length) {
        box.innerHTML = '<div class="empty-state">No recent log lines.</div>';
        return;
      }
      lines.forEach(appendActivityLine);
    } catch (e) {
      /* keep quiet, SSE might still work */
    }
  }

  function connectStream() {
    try {
      var es = new EventSource("/api/logs/stream");
      es.onmessage = function (ev) {
        try {
          var line = JSON.parse(ev.data);
          appendActivityLine(line);
        } catch (parseErr) { /* ignore malformed */ }
      };
      es.onerror = function () { /* browser auto-reconnects */ };
    } catch (e) { /* EventSource unsupported, polling covers us */ }
  }

  async function doAction(url, confirmMsg, busyBtn) {
    if (confirmMsg && !confirm(confirmMsg)) return;
    var btn = document.getElementById(busyBtn);
    var originalText = btn ? btn.textContent : "";
    if (btn) { btn.disabled = true; btn.textContent = "Working..."; }
    try {
      var res = await ToshiroDash.apiFetch(url, { method: "POST" });
      ToshiroDash.showToast(res.message || "Done", "success");
      setTimeout(loadStatus, 800);
    } catch (e) {
      ToshiroDash.showToast(e.message || "Action failed", "error");
    } finally {
      if (btn) { btn.textContent = originalText; }
      setButtons();
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    document.getElementById("refresh-btn").addEventListener("click", function () {
      loadStatus();
      loadRecentActivity();
    });
    document.getElementById("start-btn").addEventListener("click", function () {
      doAction("/api/system/start", null, "start-btn");
    });
    document.getElementById("stop-btn").addEventListener("click", function () {
      doAction("/api/system/stop", "Stop the bot now? Active chat sessions will be dropped.", "stop-btn");
    });
    document.getElementById("restart-btn").addEventListener("click", function () {
      doAction("/api/system/restart", "Restart the bot? This briefly drops all connections.", "restart-btn");
    });

    loadStatus();
    loadRecentActivity();
    connectStream();
    pollTimer = setInterval(loadStatus, POLL_MS);
  });

  window.addEventListener("beforeunload", function () {
    if (pollTimer) clearInterval(pollTimer);
  });
})();
