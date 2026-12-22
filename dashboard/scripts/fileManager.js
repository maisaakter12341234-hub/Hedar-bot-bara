"use strict";

/**
 * fileManager.js — safe file operations for the Goat Bot dashboard "Files" page
 * Developed by Toshiro Editz
 *
 * Everything is confined to `root` (symlinks that point outside are refused).
 * Deleting moves to .file-trash, every overwrite keeps a backup in .file-backups.
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const HIDDEN_DEFAULT = new Set(["node_modules", ".git", ".file-backups", ".file-trash", ".file-audit.log"]);
const NEVER_ACCESS = new Set([".session_secret"]); // not even an admin gets this one through the browser
const KEEP_BACKUPS = 10;

class FMError extends Error {
	constructor(code, message, extra) {
		super(message || code);
		this.code = code;
		Object.assign(this, extra || {});
	}
}

function createFileManager(options) {
	const root = fs.realpathSync(path.resolve(options.root));
	const maxEditBytes = options.maxEditBytes || 2 * 1024 * 1024;
	const maxUploadBytes = options.maxUploadBytes || 50 * 1024 * 1024;
	const backupDir = path.join(root, ".file-backups");
	const trashDir = path.join(root, ".file-trash");

	function within(base, target) {
		const rel = path.relative(base, target);
		return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
	}

	// resolve a user supplied relative path to an absolute one inside root
	function resolve(rel, { mustExist = false } = {}) {
		rel = String(rel === undefined || rel === null ? "" : rel).replace(/\\/g, "/");
		if (rel.includes("\0")) throw new FMError("BAD_PATH", "Invalid path");
		const abs = path.resolve(root, "." + path.sep + rel);
		if (!within(root, abs)) throw new FMError("OUTSIDE_ROOT", "Path is outside the bot folder");

		// the part that already exists must also stay inside root after following symlinks
		let probe = abs;
		while (!fs.existsSync(probe)) {
			const up = path.dirname(probe);
			if (up === probe) break;
			probe = up;
		}
		let real;
		try { real = fs.realpathSync(probe); } catch (_) { real = probe; }
		if (!within(root, real)) throw new FMError("OUTSIDE_ROOT", "Path leaves the bot folder through a symlink");

		const relClean = path.relative(root, abs).split(path.sep).join("/");
		for (const part of relClean.split("/")) {
			if (NEVER_ACCESS.has(part)) throw new FMError("FORBIDDEN", "This file can not be opened from the browser");
		}
		if (mustExist && !fs.existsSync(abs)) throw new FMError("NOT_FOUND", "Not found");
		return { abs, rel: relClean };
	}

	function isHidden(name, showHidden) {
		if (NEVER_ACCESS.has(name)) return true;
		return !showHidden && HIDDEN_DEFAULT.has(name);
	}

	function list(rel, { showHidden = false } = {}) {
		const { abs, rel: clean } = resolve(rel, { mustExist: true });
		if (!fs.statSync(abs).isDirectory()) throw new FMError("NOT_DIR", "Not a folder");
		const entries = [];
		for (const d of fs.readdirSync(abs, { withFileTypes: true })) {
			if (isHidden(d.name, showHidden)) continue;
			let st;
			try { st = fs.statSync(path.join(abs, d.name)); } catch (_) { continue; } // broken symlink
			entries.push({
				name: d.name,
				type: st.isDirectory() ? "dir" : "file",
				size: st.isDirectory() ? null : st.size,
				mtime: st.mtimeMs,
				symlink: d.isSymbolicLink()
			});
		}
		entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === "dir" ? -1 : 1));
		return { path: clean, entries };
	}

	function looksBinary(buf) {
		const n = Math.min(buf.length, 8000);
		for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
		return false;
	}

	function read(rel) {
		const { abs, rel: clean } = resolve(rel, { mustExist: true });
		const st = fs.statSync(abs);
		if (!st.isFile()) throw new FMError("NOT_FILE", "Not a file");
		if (st.size > maxEditBytes) throw new FMError("TOO_LARGE", "File is larger than " + Math.round(maxEditBytes / 1024) + " KB, download it instead", { size: st.size });
		const buf = fs.readFileSync(abs);
		if (looksBinary(buf)) throw new FMError("BINARY", "Binary file, download it instead", { size: st.size });
		return { path: clean, content: buf.toString("utf8"), size: st.size, mtime: st.mtimeMs };
	}

	function checkSyntax(rel, content) {
		const ext = path.extname(rel).toLowerCase();
		try {
			if (ext === ".json") JSON.parse(content);
			else if (ext === ".js" || ext === ".cjs") new vm.Script(content.replace(/^#!.*/, ""), { filename: rel }); // compile only, never runs
		}
		catch (e) {
			const m = /:(\d+)/.exec(String(e.stack || "").split("\n")[0]);
			throw new FMError("SYNTAX", e.message, { line: m ? Number(m[1]) : undefined });
		}
	}

	function backup(abs, rel) {
		if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
		const dir = path.join(backupDir, rel.split("/").join("__"));
		fs.mkdirSync(dir, { recursive: true });
		const dest = path.join(dir, String(Date.now()) + ".bak");
		fs.copyFileSync(abs, dest);
		const all = fs.readdirSync(dir).sort();
		for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) fs.unlinkSync(path.join(dir, old));
		return path.relative(root, dest).split(path.sep).join("/");
	}

	function atomicWrite(abs, data) {
		const tmp = abs + ".tmp-" + process.pid + "-" + Date.now();
		fs.writeFileSync(tmp, data);
		try {
			if (fs.existsSync(abs)) fs.chmodSync(tmp, fs.statSync(abs).mode);
		} catch (_) { /* keep default mode */ }
		fs.renameSync(tmp, abs);
	}

	function write(rel, content, { expectedMtime, force = false } = {}) {
		const { abs, rel: clean } = resolve(rel);
		if (typeof content !== "string") throw new FMError("BAD_CONTENT", "content must be a string");
		if (Buffer.byteLength(content) > maxEditBytes) throw new FMError("TOO_LARGE", "Content is too large");
		if (!fs.existsSync(path.dirname(abs))) throw new FMError("NOT_FOUND", "Parent folder does not exist");
		if (fs.existsSync(abs)) {
			const st = fs.statSync(abs);
			if (!st.isFile()) throw new FMError("NOT_FILE", "Not a file");
			if (expectedMtime !== undefined && expectedMtime !== null && Math.abs(st.mtimeMs - Number(expectedMtime)) > 1 && !force)
				throw new FMError("CONFLICT", "The file changed on the server after you opened it", { mtime: st.mtimeMs });
		}
		if (!force) checkSyntax(clean, content);
		const bak = backup(abs, clean);
		atomicWrite(abs, content);
		return { path: clean, mtime: fs.statSync(abs).mtimeMs, size: Buffer.byteLength(content), backup: bak };
	}

	function createFile(rel) {
		const { abs, rel: clean } = resolve(rel);
		if (fs.existsSync(abs)) throw new FMError("EXISTS", "Already exists");
		if (!fs.existsSync(path.dirname(abs))) throw new FMError("NOT_FOUND", "Parent folder does not exist");
		fs.writeFileSync(abs, "", { flag: "wx" });
		return { path: clean };
	}

	function mkdir(rel) {
		const { abs, rel: clean } = resolve(rel);
		if (fs.existsSync(abs)) throw new FMError("EXISTS", "Already exists");
		fs.mkdirSync(abs, { recursive: true });
		return { path: clean };
	}

	function rename(fromRel, toRel) {
		const a = resolve(fromRel, { mustExist: true });
		const b = resolve(toRel);
		if (a.rel === "") throw new FMError("FORBIDDEN", "Can not rename the bot folder");
		if (fs.existsSync(b.abs)) throw new FMError("EXISTS", "Target already exists");
		if (!fs.existsSync(path.dirname(b.abs))) throw new FMError("NOT_FOUND", "Target folder does not exist");
		if (within(a.abs, b.abs) && a.abs !== b.abs) throw new FMError("BAD_PATH", "Can not move a folder into itself");
		fs.renameSync(a.abs, b.abs);
		return { path: b.rel };
	}

	function remove(rel) {
		const { abs, rel: clean } = resolve(rel, { mustExist: true });
		if (clean === "") throw new FMError("FORBIDDEN", "Can not delete the bot folder");
		fs.mkdirSync(trashDir, { recursive: true });
		const dest = path.join(trashDir, Date.now() + "-" + clean.split("/").join("__"));
		fs.renameSync(abs, dest);
		return { path: clean, trashed: path.relative(root, dest).split(path.sep).join("/") };
	}

	function saveUpload(dirRel, filename, buffer) {
		const safeName = path.basename(String(filename || "")).replace(/[\0/\\]/g, "");
		if (!safeName || safeName === "." || safeName === "..") throw new FMError("BAD_PATH", "Bad file name");
		if (buffer.length > maxUploadBytes) throw new FMError("TOO_LARGE", "Upload is too large");
		const target = resolve((dirRel ? String(dirRel).replace(/\/+$/, "") + "/" : "") + safeName);
		if (!fs.existsSync(path.dirname(target.abs))) throw new FMError("NOT_FOUND", "Folder does not exist");
		backup(target.abs, target.rel);
		atomicWrite(target.abs, buffer);
		return { path: target.rel, size: buffer.length };
	}

	function downloadPath(rel) {
		const { abs, rel: clean } = resolve(rel, { mustExist: true });
		if (!fs.statSync(abs).isFile()) throw new FMError("NOT_FILE", "Not a file");
		return { abs, name: path.basename(clean) };
	}

	return { root, list, read, write, createFile, mkdir, rename, remove, saveUpload, downloadPath, FMError };
}

module.exports = { createFileManager, FMError };
