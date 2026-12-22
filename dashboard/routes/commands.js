"use strict";

const express = require("express");
const fs = require("fs");
const path = require("path");
const { createFileManager, FMError } = require("../scripts/fileManager.js");

/**
 * Commands manager — Developed by Toshiro Editz
 * Lists and edits the source of scripts/cmds/*.js and scripts/events/*.js,
 * reusing the same safe file manager (backups, atomic writes, syntax check)
 * the Files page uses, scoped down to just these two folders.
 */
module.exports = function () {
	const router = express.Router();
	const root = process.cwd();
	const fm = createFileManager({ root });
	const FOLDERS = ["scripts/cmds", "scripts/events"];

	function assertAllowed(rel) {
		const clean = String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "");
		if (!FOLDERS.some(f => clean === f || clean.startsWith(f + "/")))
			throw new FMError("FORBIDDEN", "Only files inside scripts/cmds or scripts/events can be managed here");
		return clean;
	}

	function fail(res, e) {
		if (!(e instanceof FMError)) {
			global.utils.log.err("COMMANDS", e && e.stack ? e.stack : e);
			return res.status(500).json({ status: "error", error: "INTERNAL", message: "Something went wrong, check the bot console" });
		}
		const httpCode = { NOT_FOUND: 404, OUTSIDE_ROOT: 403, FORBIDDEN: 403, CONFLICT: 409, SYNTAX: 422, BINARY: 415 }[e.code] || 400;
		const body = { status: "error", error: e.code, message: e.message };
		if (e.line) body.line = e.line;
		if (e.mtime) body.mtime = e.mtime;
		res.status(httpCode).json(body);
	}

	function readCommandMeta(folder, filename) {
		const abs = path.join(root, folder, filename);
		let name = filename.replace(/\.js$/, ""), category = null, role = null, version = null, description = null;
		try {
			delete require.cache[require.resolve(abs)];
			const mod = require(abs);
			if (mod && mod.config) {
				name = mod.config.name || name;
				category = mod.config.category || null;
				role = typeof mod.config.role === "number" ? mod.config.role : null;
				version = mod.config.version || null;
				const d = mod.config.description;
				description = typeof d === "string" ? d : (d && (d.en || d.vi)) || null;
			}
		} catch (_) { /* file may have a syntax error right now; list it anyway */ }
		const st = fs.statSync(abs);
		return { file: `${folder}/${filename}`, name, category, role, version, description, size: st.size, mtime: st.mtimeMs };
	}

	router.get("/", (req, res) => {
		try {
			const result = [];
			for (const folder of FOLDERS) {
				const abs = path.join(root, folder);
				if (!fs.existsSync(abs)) continue;
				for (const f of fs.readdirSync(abs)) {
					if (!f.endsWith(".js")) continue;
					try { result.push({ type: folder.endsWith("cmds") ? "command" : "event", ...readCommandMeta(folder, f) }); }
					catch (e) { result.push({ type: folder.endsWith("cmds") ? "command" : "event", file: `${folder}/${f}`, name: f, error: e.message }); }
				}
			}
			result.sort((a, b) => a.file.localeCompare(b.file));
			res.json({ status: "success", commands: result });
		} catch (e) { fail(res, e); }
	});

	router.get("/source", (req, res) => {
		try {
			const rel = assertAllowed(req.query.file);
			const r = fm.read(rel);
			res.json({ status: "success", ...r });
		} catch (e) { fail(res, e); }
	});

	router.post("/source", (req, res) => {
		try {
			const b = req.body || {};
			const rel = assertAllowed(b.file);
			const r = fm.write(rel, b.content, { expectedMtime: b.mtime, force: b.force === true });
			res.json({ status: "success", ...r });
		} catch (e) { fail(res, e); }
	});

	return router;
};
