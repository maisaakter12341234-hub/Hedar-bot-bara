(function () {
  "use strict";

  var params = new URLSearchParams(location.search);
  var threadID = params.get("id");
  var debounceTimers = {};

  function qs(id) { return document.getElementById(id); }

  function debounce(key, fn, ms) {
    clearTimeout(debounceTimers[key]);
    debounceTimers[key] = setTimeout(fn, ms);
  }

  function setupTabs() {
    document.querySelectorAll(".tab-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        document.querySelectorAll(".tab-btn").forEach(function (b) { b.classList.remove("active"); });
        document.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.remove("active"); });
        btn.classList.add("active");
        qs("panel-" + btn.dataset.tab).classList.add("active");
      });
    });
  }

  function setupChips() {
    document.querySelectorAll(".chip").forEach(function (chip) {
      chip.addEventListener("click", function () {
        var panel = chip.closest(".tab-panel");
        var textarea = panel ? panel.querySelector("textarea") : null;
        if (!textarea) return;
        var insert = chip.dataset.insert;
        var start = textarea.selectionStart || textarea.value.length;
        var end = textarea.selectionEnd || textarea.value.length;
        textarea.value = textarea.value.slice(0, start) + insert + textarea.value.slice(end);
        textarea.focus();
        textarea.dispatchEvent(new Event("input"));
      });
    });
  }

  async function updatePreview(kind, template) {
    var previewEl = qs(kind + "-preview");
    if (!template) {
      previewEl.textContent = "Type a message to preview it here.";
      return;
    }
    try {
      var res = await ToshiroDash.apiFetch("/api/threads/" + encodeURIComponent(threadID) + "/preview", {
        method: "POST",
        body: { template: template, kind: kind },
      });
      previewEl.textContent = res.preview != null ? res.preview : template;
    } catch (e) {
      previewEl.textContent = "Preview error: " + (e.message || "could not render preview");
    }
  }

  function bindPreview(kind, textareaId) {
    var textarea = qs(textareaId);
    textarea.addEventListener("input", function () {
      debounce(kind, function () { updatePreview(kind, textarea.value); }, 400);
    });
  }

  async function loadThread() {
    if (!threadID) {
      qs("thread-title").textContent = "No thread selected";
      ToshiroDash.showToast("Missing thread id in URL", "error");
      return;
    }
    try {
      var t = await ToshiroDash.apiFetch("/api/threads/" + encodeURIComponent(threadID));
      qs("thread-title").textContent = t.threadName || "Unnamed thread";
      qs("thread-sub").textContent = "ID: " + t.threadID + " · " + (t.memberCount != null ? t.memberCount + " members" : "");

      var settings = t.settings || {};
      var welcomeOn = settings.sendWelcomeMessage !== false;
      var leaveOn = settings.sendLeaveMessage !== false;

      qs("welcome-enable").checked = welcomeOn;
      qs("welcome-text").value = t.welcomeMessage || "";
      qs("welcome-text").placeholder = t.defaultWelcomeMessage || "";

      qs("leave-enable").checked = leaveOn;
      qs("leave-text").value = t.leaveMessage || "";
      qs("leave-text").placeholder = t.defaultLeaveMessage || "";

      qs("rankup-text").value = t.rankupMessage || "";

      if (t.welcomeMessage) updatePreview("welcome", t.welcomeMessage);
      if (t.leaveMessage) updatePreview("leave", t.leaveMessage);
      if (t.rankupMessage) updatePreview("rankup", t.rankupMessage);
    } catch (e) {
      qs("thread-title").textContent = "Thread not found";
      ToshiroDash.showToast(e.message || "Failed to load thread", "error");
    }
  }

  async function saveWelcome() {
    var btn = qs("welcome-save");
    btn.disabled = true;
    try {
      await ToshiroDash.apiFetch("/api/threads/" + encodeURIComponent(threadID) + "/welcome", {
        method: "POST",
        body: { message: qs("welcome-text").value, enable: qs("welcome-enable").checked },
      });
      ToshiroDash.showToast("Welcome message saved", "success");
    } catch (e) {
      ToshiroDash.showToast(e.message || "Failed to save welcome message", "error");
    } finally {
      btn.disabled = false;
    }
  }

  async function saveLeave() {
    var btn = qs("leave-save");
    btn.disabled = true;
    try {
      await ToshiroDash.apiFetch("/api/threads/" + encodeURIComponent(threadID) + "/leave", {
        method: "POST",
        body: { message: qs("leave-text").value, enable: qs("leave-enable").checked },
      });
      ToshiroDash.showToast("Leave message saved", "success");
    } catch (e) {
      ToshiroDash.showToast(e.message || "Failed to save leave message", "error");
    } finally {
      btn.disabled = false;
    }
  }

  async function saveRankup() {
    var btn = qs("rankup-save");
    btn.disabled = true;
    try {
      await ToshiroDash.apiFetch("/api/threads/" + encodeURIComponent(threadID) + "/rankup", {
        method: "POST",
        body: { message: qs("rankup-text").value },
      });
      ToshiroDash.showToast("Rankup message saved", "success");
    } catch (e) {
      ToshiroDash.showToast(e.message || "Failed to save rankup message", "error");
    } finally {
      btn.disabled = false;
    }
  }

  function renderLeaderboard(data) {
    var box = qs("leaderboard-list");
    var list = data.leaderboard || [];
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">No leaderboard data yet.</div>';
      return;
    }
    box.innerHTML = list.map(function (u, i) {
      var avatar = u.avatarUrl
        ? '<img class="avatar" src="' + ToshiroDash.escapeHtml(u.avatarUrl) + '" alt="" onerror="this.style.visibility=\'hidden\'" />'
        : '<div class="avatar"></div>';
      return (
        '<div class="list-row">' +
        '<div class="rank-badge">#' + (i + 1) + "</div>" +
        avatar +
        '<div style="flex:1;min-width:0;">' +
        '<div style="font-weight:600;">' + ToshiroDash.escapeHtml(u.name || u.userID || "Unknown") + "</div>" +
        '<div class="muted">' + (u.exp != null ? u.exp + " exp" : "") + "</div>" +
        "</div>" +
        '<span class="level-badge">Lv. ' + (u.level != null ? u.level : "?") + "</span>" +
        "</div>"
      );
    }).join("");
  }

  async function loadLeaderboard() {
    try {
      var data = await ToshiroDash.apiFetch("/api/threads/leaderboard?limit=20");
      renderLeaderboard(data);
    } catch (e) {
      qs("leaderboard-list").innerHTML = '<div class="empty-state">Could not load leaderboard.</div>';
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    setupTabs();
    setupChips();
    bindPreview("welcome", "welcome-text");
    bindPreview("leave", "leave-text");
    bindPreview("rankup", "rankup-text");

    qs("welcome-save").addEventListener("click", saveWelcome);
    qs("leave-save").addEventListener("click", saveLeave);
    qs("rankup-save").addEventListener("click", saveRankup);

    loadThread();
    loadLeaderboard();
  });
})();
