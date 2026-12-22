/* ToshiroBot Dashboard - shared bootstrap: branding, auth guard, apiFetch, toast, sidebar nav */
(function () {
  "use strict";

  var CURRENT_PAGE = (location.pathname.split("/").pop() || "index.html");

  var NAV_ITEMS = [
    { href: "index.html", label: "Dashboard", icon: "home" },
    { href: "threads.html", label: "Threads", icon: "threads" },
    { href: "commands.html", label: "Commands", icon: "commands" },
    { href: "files.html", label: "Files", icon: "files" },
    { href: "logs.html", label: "Logs", icon: "logs" },
  ];

  var ICONS = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/></svg>',
    threads: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/></svg>',
    commands: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l6-6-6-6"/><path d="M12 19h8"/></svg>',
    files: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>',
    logs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v16H4z"/><path d="M8 9h8M8 13h8M8 17h4"/></svg>',
    logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>',
    menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M3 12h18M3 18h18"/></svg>',
  };

  function el(html) {
    var t = document.createElement("template");
    t.innerHTML = html.trim();
    return t.content.firstChild;
  }

  function buildSidebar() {
    var mount = document.getElementById("sidebar");
    if (!mount) return;
    var links = NAV_ITEMS.map(function (item) {
      var active = item.href === CURRENT_PAGE ? " active" : "";
      return '<a class="nav-link' + active + '" href="' + item.href + '">' + ICONS[item.icon] + "<span>" + item.label + "</span></a>";
    }).join("");

    mount.innerHTML =
      '<div class="brand"><span class="flake">❄️</span><span class="brand-name">ToshiroBot Dashboard</span></div>' +
      '<nav class="nav-group">' + links + "</nav>" +
      '<div class="sidebar-footer"><button class="btn-logout" id="logout-btn" type="button">' + ICONS.logout + "<span>Logout</span></button></div>";

    var logoutBtn = document.getElementById("logout-btn");
    if (logoutBtn) logoutBtn.addEventListener("click", ToshiroDash.logout);
  }

  function buildTopbar() {
    if (document.querySelector(".topbar")) return;
    var sidebar = document.getElementById("sidebar");
    if (!sidebar) return;
    var main = document.querySelector(".main") || document.body;
    var bar = el(
      '<div class="topbar"><button class="hamburger" id="hamburger-btn" type="button" aria-label="Menu">' +
        ICONS.menu +
        '</button><span class="brand-name" style="font-weight:700;">ToshiroBot Dashboard</span><span style="width:38px"></span></div>'
    );
    main.insertBefore(bar, main.firstChild);

    var backdrop = el('<div class="sidebar-backdrop" id="sidebar-backdrop"></div>');
    document.body.appendChild(backdrop);

    function toggle(open) {
      sidebar.classList.toggle("open", open);
      backdrop.classList.toggle("show", open);
    }
    document.getElementById("hamburger-btn").addEventListener("click", function () {
      toggle(!sidebar.classList.contains("open"));
    });
    backdrop.addEventListener("click", function () { toggle(false); });
  }

  function showToast(message, type) {
    var stack = document.getElementById("toast-stack");
    if (!stack) {
      stack = el('<div id="toast-stack"></div>');
      document.body.appendChild(stack);
    }
    var node = el('<div class="toast ' + (type || "") + '"></div>');
    node.textContent = message;
    stack.appendChild(node);
    setTimeout(function () {
      node.style.transition = "opacity 0.25s ease";
      node.style.opacity = "0";
      setTimeout(function () { node.remove(); }, 260);
    }, 4200);
  }

  function setBrand(botName) {
    var name = (botName || "Toshiro") + " Dashboard";
    document.title = name;
    document.querySelectorAll(".brand-name").forEach(function (elm) {
      elm.textContent = name;
    });
  }

  async function apiFetch(url, opts) {
    opts = opts || {};
    var headers = Object.assign({}, opts.headers || {});
    var body = opts.body;
    if (body && !(body instanceof FormData)) {
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      if (typeof body !== "string") body = JSON.stringify(body);
    }
    var res;
    try {
      res = await fetch(url, {
        method: opts.method || "GET",
        headers: headers,
        body: body,
        credentials: "same-origin",
      });
    } catch (networkErr) {
      var errOut = { status: "error", message: "Network error: could not reach the server." };
      throw errOut;
    }
    var data;
    try {
      data = await res.json();
    } catch (parseErr) {
      data = { status: res.ok ? "success" : "error", message: res.ok ? "" : ("Request failed (" + res.status + ")") };
    }
    if (!res.ok || data.status === "error") {
      data.status = "error";
      data.message = data.message || "Request failed (" + res.status + ")";
      data.httpStatus = res.status;
      throw data;
    }
    return data;
  }

  async function logout() {
    try {
      await apiFetch("/api/logout", { method: "POST" });
    } catch (e) {
      /* ignore - redirect anyway */
    }
    location.href = "login.html";
  }

  function formatUptime(seconds) {
    seconds = Math.max(0, Math.floor(Number(seconds) || 0));
    var h = Math.floor(seconds / 3600);
    var m = Math.floor((seconds % 3600) / 60);
    var s = seconds % 60;
    var parts = [];
    if (h) parts.push(h + "h");
    if (m || h) parts.push(m + "m");
    parts.push(s + "s");
    return parts.join(" ");
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  async function bootstrap() {
    buildSidebar();
    buildTopbar();
    try {
      var me = await apiFetch("/api/me");
      setBrand(me.botName);
      if (!me.authed && CURRENT_PAGE !== "login.html") {
        location.href = "login.html";
        return;
      }
      if (me.authed && CURRENT_PAGE === "login.html") {
        location.href = "index.html";
        return;
      }
    } catch (e) {
      setBrand("Toshiro");
      if (CURRENT_PAGE !== "login.html") {
        location.href = "login.html";
      }
    }
  }

  window.ToshiroDash = {
    apiFetch: apiFetch,
    showToast: showToast,
    logout: logout,
    formatUptime: formatUptime,
    escapeHtml: escapeHtml,
    bootstrap: bootstrap,
    el: el,
  };

  if (CURRENT_PAGE !== "login.html" && CURRENT_PAGE !== "404.html") {
    document.addEventListener("DOMContentLoaded", bootstrap);
  }
})();
