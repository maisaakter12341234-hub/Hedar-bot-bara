(function () {
  "use strict";

  var currentPath = "";
  var currentFile = null; // { path, mtime }

  function qs(id) { return document.getElementById(id); }

  function joinPath(dir, name) {
    return dir ? dir.replace(/\/$/, "") + "/" + name : name;
  }

  function fmtSize(bytes) {
    if (bytes == null) return "";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function showDisabled(message) {
    qs("disabled-notice").style.display = "";
    qs("disabled-message").textContent = message;
    qs("browser-view").style.display = "none";
    qs("editor-view").style.display = "none";
  }

  function renderBreadcrumb() {
    var parts = currentPath ? currentPath.split("/").filter(Boolean) : [];
    var html = '<a href="#" data-path="">root</a>';
    var acc = "";
    parts.forEach(function (p) {
      acc = acc ? acc + "/" + p : p;
      html += '<span class="sep">/</span><a href="#" data-path="' + ToshiroDash.escapeHtml(acc) + '">' + ToshiroDash.escapeHtml(p) + "</a>";
    });
    qs("breadcrumb").innerHTML = html;
    qs("breadcrumb").querySelectorAll("a").forEach(function (a) {
      a.addEventListener("click", function (ev) {
        ev.preventDefault();
        loadDir(a.dataset.path);
      });
    });
  }

  function renderList(entries) {
    var box = qs("file-list");
    if (!entries.length) {
      box.innerHTML = '<div class="empty-state">This folder is empty.</div>';
      return;
    }
    var sorted = entries.slice().sort(function (a, b) {
      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
      return (a.name || "").localeCompare(b.name || "");
    });
    box.innerHTML = sorted.map(function (e) {
      var icon = e.type === "dir" ? "📁" : "📄";
      if (e.symlink) icon = "🔗";
      var meta = e.type === "dir" ? "Folder" : fmtSize(e.size);
      return (
        '<div class="list-row clickable" data-name="' + ToshiroDash.escapeHtml(e.name) + '" data-type="' + e.type + '">' +
        '<span style="font-size:19px;">' + icon + "</span>" +
        '<div style="flex:1;min-width:0;">' +
        '<div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + ToshiroDash.escapeHtml(e.name) + "</div>" +
        '<div class="muted">' + meta + "</div>" +
        "</div>" +
        "</div>"
      );
    }).join("");

    box.querySelectorAll(".list-row").forEach(function (row) {
      row.addEventListener("click", function () {
        var name = row.dataset.name;
        var path = joinPath(currentPath, name);
        if (row.dataset.type === "dir") {
          loadDir(path);
        } else {
          openFile(path);
        }
      });
    });
  }

  async function loadDir(path) {
    try {
      var data = await ToshiroDash.apiFetch("/api/files/list?path=" + encodeURIComponent(path || ""));
      currentPath = data.path || path || "";
      renderBreadcrumb();
      renderList(data.entries || []);
      qs("browser-view").style.display = "";
      qs("editor-view").style.display = "none";
    } catch (e) {
      if (e.httpStatus === 404 && /turned off/i.test(e.message || "")) {
        showDisabled(e.message);
      } else {
        qs("file-list").innerHTML = '<div class="empty-state">Could not load this folder.</div>';
        ToshiroDash.showToast(e.message || "Failed to list files", "error");
      }
    }
  }

  function showEditor() {
    qs("browser-view").style.display = "none";
    qs("editor-view").style.display = "";
    qs("save-anyway-wrap").style.display = "none";
    qs("file-editor-error").classList.remove("show");
  }

  async function openFile(path) {
    try {
      var data = await ToshiroDash.apiFetch("/api/files/read?path=" + encodeURIComponent(path));
      currentFile = { path: path, mtime: data.mtime };
      qs("file-editor-name").textContent = path;
      qs("file-editor-textarea").value = data.content || "";
      qs("download-link").href = "/api/files/download?path=" + encodeURIComponent(path);
      showEditor();
    } catch (e) {
      ToshiroDash.showToast(e.message || "Failed to open file", "error");
    }
  }

  async function saveFile(force) {
    if (!currentFile) return;
    var btn = qs("save-btn");
    var errBox = qs("file-editor-error");
    errBox.classList.remove("show");
    qs("save-anyway-wrap").style.display = "none";
    btn.disabled = true;
    try {
      var body = { path: currentFile.path, content: qs("file-editor-textarea").value, mtime: currentFile.mtime };
      if (force) body.force = true;
      var res = await ToshiroDash.apiFetch("/api/files/write", { method: "POST", body: body });
      currentFile.mtime = res.mtime || currentFile.mtime;
      ToshiroDash.showToast("File saved.", "success");
    } catch (e) {
      if (e.httpStatus === 409) {
        errBox.textContent = e.message || "This file changed elsewhere since you opened it.";
        errBox.classList.add("show");
        qs("save-anyway-wrap").style.display = "";
      } else if (e.httpStatus === 422) {
        errBox.textContent = (e.message || "Syntax error.") + (e.line ? " (line " + e.line + ")" : "");
        errBox.classList.add("show");
      } else {
        errBox.textContent = e.message || "Failed to save file.";
        errBox.classList.add("show");
      }
    } finally {
      btn.disabled = false;
    }
  }

  async function newFile() {
    var name = prompt("New file name (relative to current folder):");
    if (!name) return;
    try {
      await ToshiroDash.apiFetch("/api/files/newfile", { method: "POST", body: { path: joinPath(currentPath, name) } });
      ToshiroDash.showToast("File created.", "success");
      loadDir(currentPath);
    } catch (e) {
      ToshiroDash.showToast(e.message || "Failed to create file", "error");
    }
  }

  async function newFolder() {
    var name = prompt("New folder name (relative to current folder):");
    if (!name) return;
    try {
      await ToshiroDash.apiFetch("/api/files/mkdir", { method: "POST", body: { path: joinPath(currentPath, name) } });
      ToshiroDash.showToast("Folder created.", "success");
      loadDir(currentPath);
    } catch (e) {
      ToshiroDash.showToast(e.message || "Failed to create folder", "error");
    }
  }

  async function renameCurrent() {
    if (!currentFile) return;
    var newName = prompt("Rename to (full relative path):", currentFile.path);
    if (!newName || newName === currentFile.path) return;
    try {
      await ToshiroDash.apiFetch("/api/files/rename", { method: "POST", body: { from: currentFile.path, to: newName } });
      ToshiroDash.showToast("Renamed.", "success");
      currentFile.path = newName;
      qs("file-editor-name").textContent = newName;
    } catch (e) {
      ToshiroDash.showToast(e.message || "Failed to rename", "error");
    }
  }

  async function deleteCurrent() {
    if (!currentFile) return;
    if (!confirm("Delete \"" + currentFile.path + "\"? It will be moved to the trash folder, not permanently destroyed.")) return;
    try {
      await ToshiroDash.apiFetch("/api/files/delete", { method: "POST", body: { path: currentFile.path } });
      ToshiroDash.showToast("Moved to trash.", "success");
      loadDir(currentPath);
    } catch (e) {
      ToshiroDash.showToast(e.message || "Failed to delete", "error");
    }
  }

  async function uploadFile(file) {
    var fd = new FormData();
    fd.append("path", currentPath);
    fd.append("file", file);
    try {
      await ToshiroDash.apiFetch("/api/files/upload", { method: "POST", body: fd });
      ToshiroDash.showToast("Uploaded.", "success");
      loadDir(currentPath);
    } catch (e) {
      ToshiroDash.showToast(e.message || "Upload failed", "error");
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    qs("back-to-browser").addEventListener("click", function (ev) { ev.preventDefault(); loadDir(currentPath); });
    qs("new-file-btn").addEventListener("click", newFile);
    qs("new-folder-btn").addEventListener("click", newFolder);
    qs("upload-btn").addEventListener("click", function () { qs("upload-input").click(); });
    qs("upload-input").addEventListener("change", function (ev) {
      if (ev.target.files && ev.target.files[0]) uploadFile(ev.target.files[0]);
      ev.target.value = "";
    });
    qs("reload-btn").addEventListener("click", function () { if (currentFile) openFile(currentFile.path); });
    qs("save-btn").addEventListener("click", function () { saveFile(false); });
    qs("save-anyway-btn").addEventListener("click", function () { saveFile(true); });
    qs("rename-btn").addEventListener("click", renameCurrent);
    qs("delete-btn").addEventListener("click", deleteCurrent);

    loadDir("");
  });
})();
