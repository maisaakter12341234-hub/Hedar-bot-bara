(function () {
  "use strict";

  var allCommands = [];
  var activeType = "all";
  var current = null; // { file, mtime }

  function qs(id) { return document.getElementById(id); }

  function render(list) {
    var box = qs("cmd-list");
    qs("cmd-count").textContent = list.length + " item" + (list.length === 1 ? "" : "s");
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">No matching commands or events.</div>';
      return;
    }
    box.innerHTML = list.map(function (c) {
      var badge = c.type === "event" ? "⚡ event" : "⌘ command";
      return (
        '<div class="list-row clickable" data-file="' + ToshiroDash.escapeHtml(c.file) + '">' +
        '<div style="flex:1;min-width:0;">' +
        '<div style="font-weight:600;">' + ToshiroDash.escapeHtml(c.name || c.file) +
        ' <span class="muted" style="font-weight:400;">' + badge + "</span></div>" +
        '<div class="muted">' + ToshiroDash.escapeHtml(c.category || "") +
        (c.description ? " · " + ToshiroDash.escapeHtml(c.description) : "") + "</div>" +
        "</div>" +
        '<span class="muted" style="font-size:12px;">' + (c.version ? "v" + ToshiroDash.escapeHtml(c.version) : "") + "</span>" +
        "</div>"
      );
    }).join("");

    box.querySelectorAll(".list-row").forEach(function (row) {
      row.addEventListener("click", function () { openFile(row.dataset.file); });
    });
  }

  function applyFilters() {
    var q = qs("cmd-search").value.trim().toLowerCase();
    var list = allCommands.filter(function (c) {
      var typeOk = activeType === "all" || c.type === activeType;
      var searchOk = !q || (c.name || "").toLowerCase().indexOf(q) !== -1 || (c.file || "").toLowerCase().indexOf(q) !== -1;
      return typeOk && searchOk;
    });
    render(list);
  }

  async function loadList() {
    try {
      var data = await ToshiroDash.apiFetch("/api/commands");
      allCommands = data.commands || [];
      applyFilters();
    } catch (e) {
      qs("cmd-list").innerHTML = '<div class="empty-state">Could not load commands.</div>';
      ToshiroDash.showToast(e.message || "Failed to load commands", "error");
    }
  }

  function showList() {
    qs("list-view").style.display = "";
    qs("editor-view").style.display = "none";
    current = null;
  }

  function showEditor() {
    qs("list-view").style.display = "none";
    qs("editor-view").style.display = "";
  }

  async function openFile(file) {
    try {
      var data = await ToshiroDash.apiFetch("/api/commands/source?file=" + encodeURIComponent(file));
      current = { file: file, mtime: data.mtime };
      qs("editor-filename").textContent = data.path || file;
      qs("editor-textarea").value = data.content || "";
      qs("editor-error").classList.remove("show");
      showEditor();
    } catch (e) {
      ToshiroDash.showToast(e.message || "Failed to open file", "error");
    }
  }

  async function saveFile() {
    if (!current) return;
    var btn = qs("editor-save");
    var errBox = qs("editor-error");
    errBox.classList.remove("show");
    btn.disabled = true;
    btn.textContent = "Saving...";
    try {
      var res = await ToshiroDash.apiFetch("/api/commands/source", {
        method: "POST",
        body: { file: current.file, content: qs("editor-textarea").value, mtime: current.mtime },
      });
      current.mtime = res.mtime || current.mtime;
      ToshiroDash.showToast("Saved. Restart the bot to apply this change.", "success");
    } catch (e) {
      if (e.httpStatus === 409) {
        errBox.textContent = (e.message || "This file changed elsewhere.") + " Reload to see the latest version before saving again.";
      } else if (e.httpStatus === 422) {
        errBox.textContent = (e.message || "Syntax error.") + (e.line ? " (line " + e.line + ")" : "");
      } else {
        errBox.textContent = e.message || "Failed to save file.";
      }
      errBox.classList.add("show");
    } finally {
      btn.disabled = false;
      btn.textContent = "Save";
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    document.querySelectorAll(".filter-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        document.querySelectorAll(".filter-btn").forEach(function (b) { b.classList.remove("active"); });
        btn.classList.add("active");
        activeType = btn.dataset.type;
        applyFilters();
      });
    });
    qs("cmd-search").addEventListener("input", applyFilters);
    qs("back-to-list").addEventListener("click", function (ev) { ev.preventDefault(); showList(); });
    qs("editor-reload").addEventListener("click", function () { if (current) openFile(current.file); });
    qs("editor-save").addEventListener("click", saveFile);

    loadList();
  });
})();
