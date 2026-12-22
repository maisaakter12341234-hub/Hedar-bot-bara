"use strict";

const express = require("express");
const fs = require("fs");
const path = require("path");
const { createFileManager, FMError } = require("../scripts/fileManager.js");

/**
 * Dashboard "Files" page — Developed by Toshiro Editz
 * Off by default. Enable in config.json:
 *   "dashBoard": { ..., "fileManager": { "enable": true, "allowedIPs": [], "readOnly": false } }
 */
module.exports = function () {
	const router = express.Router();
	const { log } = global.utils;
	const root = process.cwd();
	const auditFile = path.join(root, ".file-audit.log");
	const hits = new Map(); // ip -> [timestamps] (simple rate limit)

	const settings = () => (global.GoatBot.config.dashBoard && global.GoatBot.config.dashBoard.fileManager) || {};
	let fm = null;
	const getFm = () => fm || (fm = createFileManager({ root }));

	function audit(req, action, detail) {
		const line = `${new Date().toISOString()} ${req.ip} ${action} ${detail || ""}\n`;
		try { fs.appendFileSync(auditFile, line); } catch (_) { /* best effort */ }
		log.warn("FILES", `${action} ${detail || ""} (${req.ip})`);
	}

	function clientIp(req) {
		return String(req.ip || req.connection.remoteAddress || "").replace(/^::ffff:/, "");
	}

	// ---------- gate: enabled, IP allow-list, same-origin writes, rate limit ----------
	function gate(req, res, next) {
		const s = settings();
		if (s.enable !== true)
			return res.status(404).json({ status: "error", message: "The file manager is turned off. Set dashBoard.fileManager.enable to true in config.json." });

		if (Array.isArray(s.allowedIPs) && s.allowedIPs.length && !s.allowedIPs.includes(clientIp(req)))
			return res.status(403).json({ status: "error", message: "Your IP is not allowed to use the file manager." });

		if (req.method !== "GET") {
			const origin = req.headers.origin || req.headers.referer;
			let ok = false;
			try { ok = !!origin && new URL(origin).host === req.headers.host; } catch (_) { ok = false; }
			if (!ok) return res.status(403).json({ status: "error", error: "BAD_ORIGIN", message: "Cross-site request blocked" });
			if (s.readOnly === true && !req.path.startsWith("/download"))
				return res.status(403).json({ status: "error", error: "READ_ONLY", message: "File manager is read-only" });
		}

		const key = clientIp(req);
		const now = Date.now();
		const arr = (hits.get(key) || []).filter(t => now - t < 60000);
		arr.push(now);
		hits.set(key, arr);
		if (arr.length > 240) return res.status(429).json({ status: "error", error: "RATE_LIMIT", message: "Too many requests, slow down" });
		next();
	}

	function fail(res, e) {
		if (!(e instanceof FMError)) {
			log.err("FILES", e && e.stack ? e.stack : e);
			return res.status(500).json({ status: "error", error: "INTERNAL", message: "Something went wrong, check the bot console" });
		}
		const httpCode = { NOT_FOUND: 404, OUTSIDE_ROOT: 403, FORBIDDEN: 403, CONFLICT: 409, EXISTS: 409, TOO_LARGE: 413, SYNTAX: 422, BINARY: 415 }[e.code] || 400;
		const body = { status: "error", error: e.code, message: e.message };
		if (e.line) body.line = e.line;
		if (e.mtime) body.mtime = e.mtime;
		if (e.size !== undefined) body.size = e.size;
		res.status(httpCode).json(body);
	}

	router.use(gate);

	router.get("/list", (req, res) => {
		try { res.json({ status: "success", ...getFm().list(req.query.path, { showHidden: req.query.hidden === "1" }) }); }
		catch (e) { fail(res, e); }
	});

	router.get("/read", (req, res) => {
		try {
			const r = getFm().read(req.query.path);
			audit(req, "READ", r.path);
			res.json({ status: "success", ...r });
		}
		catch (e) { fail(res, e); }
	});

	router.post("/write", (req, res) => {
		try {
			const b = req.body || {};
			const r = getFm().write(b.path, b.content, { expectedMtime: b.mtime, force: b.force === true });
			audit(req, b.force === true ? "WRITE_FORCE" : "WRITE", `${r.path} (${r.size} bytes)`);
			res.json({ status: "success", ...r });
		}
		catch (e) { fail(res, e); }
	});

	router.post("/newfile", (req, res) => {
		try { const r = getFm().createFile((req.body || {}).path); audit(req, "NEWFILE", r.path); res.json({ status: "success", ...r }); }
		catch (e) { fail(res, e); }
	});

	router.post("/mkdir", (req, res) => {
		try { const r = getFm().mkdir((req.body || {}).path); audit(req, "MKDIR", r.path); res.json({ status: "success", ...r }); }
		catch (e) { fail(res, e); }
	});

	router.post("/rename", (req, res) => {
		try {
			const b = req.body || {};
			const r = getFm().rename(b.from, b.to);
			audit(req, "RENAME", `${b.from} -> ${r.path}`);
			res.json({ status: "success", ...r });
		}
		catch (e) { fail(res, e); }
	});

	router.post("/delete", (req, res) => {
		try { const r = getFm().remove((req.body || {}).path); audit(req, "DELETE", `${r.path} -> ${r.trashed}`); res.json({ status: "success", ...r }); }
		catch (e) { fail(res, e); }
	});

	router.post("/upload", (req, res) => {
		try {
			const f = req.files && req.files.file;
			if (!f) return res.status(400).json({ status: "error", error: "NO_FILE", message: "No file received" });
			const r = getFm().saveUpload(req.body && req.body.path, f.name, f.data);
			audit(req, "UPLOAD", `${r.path} (${r.size} bytes)`);
			res.json({ status: "success", ...r });
		}
		catch (e) { fail(res, e); }
	});

	router.get("/download", (req, res) => {
		try {
			const d = getFm().downloadPath(req.query.path);
			audit(req, "DOWNLOAD", d.name);
			res.download(d.abs, d.name);
		}
		catch (e) { fail(res, e); }
	});

	return router;
};
