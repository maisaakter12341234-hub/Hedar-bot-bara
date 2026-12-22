(function () {
  "use strict";

  var allThreads = [];

  function render(list) {
    var box = document.getElementById("thread-list");
    document.getElementById("thread-count").textContent = list.length + " thread" + (list.length === 1 ? "" : "s");
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">No threads match.</div>';
      return;
    }
    box.innerHTML = list.map(function (t) {
      var icon = t.isGroup ? "👥" : "👤";
      var members = t.isGroup ? (t.memberCount || 0) + " members" : "Direct message";
      return (
        '<a class="list-row clickable" href="thread.html?id=' + encodeURIComponent(t.threadID) + '" style="text-decoration:none;color:inherit;">' +
        '<span style="font-size:20px;">' + icon + "</span>" +
        '<div style="flex:1;min-width:0;">' +
        '<div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + ToshiroDash.escapeHtml(t.threadName || "Unnamed thread") + "</div>" +
        '<div class="muted">' + members + "</div>" +
        "</div>" +
        '<span class="muted" style="font-family:var(--mono);font-size:11.5px;">' + ToshiroDash.escapeHtml(t.threadID) + "</span>" +
        "</a>"
      );
    }).join("");
  }

  function applyFilter() {
    var q = document.getElementById("thread-search").value.trim().toLowerCase();
    if (!q) { render(allThreads); return; }
    render(allThreads.filter(function (t) {
      return (t.threadName || "").toLowerCase().indexOf(q) !== -1 || (t.threadID || "").indexOf(q) !== -1;
    }));
  }

  async function load() {
    try {
      var data = await ToshiroDash.apiFetch("/api/threads");
      allThreads = data.threads || [];
      render(allThreads);
    } catch (e) {
      document.getElementById("thread-list").innerHTML = '<div class="empty-state">Could not load threads.</div>';
      ToshiroDash.showToast(e.message || "Failed to load threads", "error");
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    document.getElementById("thread-search").addEventListener("input", applyFilter);
    load();
  });
})();
