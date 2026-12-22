"use strict";

// GoatBot version of the supplied Mirai file manager.
// Features kept: browse the whole bot project, pagination, image preview,
// raw paste links, delete files/folders, and install + hot-reload a command
// from a replied raw link.

const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");

const CMD_NAME = "file";
const PASTEBIN_API = "https://pastebin-raw.vercel.app";
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp"];
const PAGE_SIZE = 100;
const BACK_REACTIONS = ["👍", "👍🏻", "like"];
const NEXT_REACTIONS = ["➡️", "➡", "right"];
const PREV_REACTIONS = ["⬅️", "⬅", "left"];

const ROOT_DIR = path.join(__dirname, "..", "..");
const COMMANDS_RELDIR = path.relative(ROOT_DIR, __dirname).split(path.sep).join("/");
const IGNORE_NAMES = new Set(["node_modules", ".git", ".env", "package-lock.json"]);

const SMALL_CAPS_MAP = {
	a: "ᴀ", b: "ʙ", c: "ᴄ", d: "ᴅ", e: "ᴇ", f: "ꜰ", g: "ɢ", h: "ʜ", i: "ɪ",
	j: "ᴊ", k: "ᴋ", l: "ʟ", m: "ᴍ", n: "ɴ", o: "ᴏ", p: "ᴘ", q: "ǫ", r: "ʀ",
	s: "s", t: "ᴛ", u: "ᴜ", v: "ᴠ", w: "ᴡ", x: "x", y: "ʏ", z: "ᴢ"
};

function styleWord(word) {
	if (!word)
		return word;
	const first = word[0];
	const rest = word.slice(1).toLowerCase().split("").map(ch => SMALL_CAPS_MAP[ch] || ch).join("");
	return first + rest;
}

function styleText(str) {
	return String(str).split(" ").map(styleWord).join(" ");
}

function isImageFile(name) {
	return IMAGE_EXTENSIONS.includes(path.extname(name).toLowerCase());
}

function extractUrl(text) {
	const match = (text || "").match(/https?:\/\/[^\s)>\]]+/i);
	return match ? match[0].replace(/[.,;!?]+$/, "") : null;
}

function extractCommandName(code) {
	const match = code.match(/name\s*:\s*["'`]([^"'`]+)["'`]/);
	return match ? match[1] : null;
}

// ---------- GoatBot state helpers (onReply / onReaction) ----------

function getStateMap(kind) {
	if (!global.GoatBot)
		global.GoatBot = {};
	if (!(global.GoatBot[kind] instanceof Map))
		global.GoatBot[kind] = new Map();
	return global.GoatBot[kind];
}

function registerReply(messageID, state) {
	if (!messageID)
		return;
	getStateMap("onReply").set(messageID, {
		...state,
		commandName: CMD_NAME,
		messageID
	});
}

function registerListState(messageID, state) {
	if (!messageID)
		return;
	const fullState = {
		...state,
		commandName: CMD_NAME,
		messageID
	};
	getStateMap("onReply").set(messageID, fullState);
	getStateMap("onReaction").set(messageID, fullState);
}

function clearState(messageID) {
	if (!messageID)
		return;
	getStateMap("onReply").delete(messageID);
	getStateMap("onReaction").delete(messageID);
}

// ---------- Install command from code ----------

function buildMiraiWrapper(code) {
	return [
		"\"use strict\";",
		"const miraiCommand = (() => {",
		"	const module = { exports: {} };",
		"	const exports = module.exports;",
		"	(function (module, exports, require, __dirname, __filename) {",
		code,
		"	})(module, exports, require, __dirname, __filename);",
		"	return module.exports;",
		"})();",
		"const miraiConfig = miraiCommand.config || {};",
		"module.exports = {",
		"	config: {",
		"		...miraiConfig,",
		"		name: miraiConfig.name,",
		"		aliases: miraiConfig.aliases || [],",
		"		version: miraiConfig.version || \"1.0.0\",",
		"		author: miraiConfig.author || miraiConfig.credits || \"Unknown\",",
		"		countDown: miraiConfig.countDown ?? miraiConfig.cooldowns ?? 0,",
		"		role: miraiConfig.role ?? miraiConfig.hasPermssion ?? miraiConfig.hasPermission ?? 0,",
		"		description: miraiConfig.description || \"\",",
		"		category: miraiConfig.category || miraiConfig.commandCategory || \"general\",",
		"		guide: miraiConfig.guide || (miraiConfig.usages ? { en: miraiConfig.usages } : undefined)",
		"	},",
		"	onStart: function (ctx) { return miraiCommand.run(ctx); },",
		"	onReply: miraiCommand.handleReply ? function (ctx) { return miraiCommand.handleReply({ ...ctx, handleReply: ctx.Reply }); } : undefined,",
		"	onReaction: miraiCommand.handleReaction ? function (ctx) { return miraiCommand.handleReaction({ ...ctx, handleReaction: ctx.Reaction }); } : undefined,",
		"	onChat: miraiCommand.handleEvent ? function (ctx) { return miraiCommand.handleEvent(ctx); } : undefined,",
		"	onLoad: miraiCommand.onLoad ? function (ctx) { return miraiCommand.onLoad(ctx); } : undefined",
		"};",
		""
	].join("\n");
}

function removeNameFromArray(list, name) {
	if (!Array.isArray(list))
		return;
	for (let i = list.length - 1; i >= 0; i--) {
		const item = list[i];
		if (item === name || item?.commandName === name)
			list.splice(i, 1);
	}
}

function registerInstalledCommand(command, filePath, ctx) {
	if (!command || typeof command !== "object" || !command.config || typeof command.config !== "object")
		throw new Error("That link isn't a valid command file (missing config).");
	if (typeof command.onStart !== "function")
		throw new Error("That link isn't a valid GoatBot/Mirai command file (missing onStart/run).");

	const name = command.config.name;
	if (!name || typeof name !== "string")
		throw new Error("That link isn't a valid command file (missing config.name).");

	let aliases = command.config.aliases || [];
	if (typeof aliases === "string")
		aliases = [aliases];
	if (!Array.isArray(aliases))
		aliases = [];

	const GoatBot = global.GoatBot || (global.GoatBot = {});
	if (!(GoatBot.commands instanceof Map))
		GoatBot.commands = new Map();
	if (!(GoatBot.aliases instanceof Map))
		GoatBot.aliases = new Map();

	for (const alias of aliases) {
		const owner = GoatBot.aliases.get(alias);
		if (owner && owner !== name)
			throw new Error(`Alias "${alias}" already exists in command "${owner}".`);
	}

	if (typeof command.onLoad === "function")
		command.onLoad(ctx);

	for (const [alias, owner] of [...GoatBot.aliases.entries()]) {
		if (owner === name)
			GoatBot.aliases.delete(alias);
	}

	removeNameFromArray(GoatBot.onChat, name);
	removeNameFromArray(GoatBot.onEvent, name);
	removeNameFromArray(GoatBot.onAnyEvent, name);
	removeNameFromArray(GoatBot.onFirstChatCommands, name);

	command.location = filePath;
	GoatBot.commands.set(name, command);
	for (const alias of aliases)
		GoatBot.aliases.set(alias, name);

	if (typeof command.onChat === "function" && Array.isArray(GoatBot.onChat))
		GoatBot.onChat.push(name);
	if (typeof command.onEvent === "function" && Array.isArray(GoatBot.onEvent))
		GoatBot.onEvent.push(name);
	if (typeof command.onAnyEvent === "function" && Array.isArray(GoatBot.onAnyEvent))
		GoatBot.onAnyEvent.push(name);
	if (typeof command.onFirstChat === "function" && Array.isArray(GoatBot.onFirstChatCommands))
		GoatBot.onFirstChatCommands.push(name);

	if (Array.isArray(GoatBot.commandFilesPath)) {
		for (let i = GoatBot.commandFilesPath.length - 1; i >= 0; i--) {
			if (GoatBot.commandFilesPath[i]?.filePath === filePath)
				GoatBot.commandFilesPath.splice(i, 1);
		}
		GoatBot.commandFilesPath.push({
			filePath,
			commandName: [name, ...aliases]
		});
	}

	return name;
}

function installCommandFromCode(code, ctx) {
	try {
		new Function(code);
	}
	catch (e) {
		return { ok: false, error: `Syntax error in fetched code: ${e.message}` };
	}

	const cmdName = extractCommandName(code);
	const safeName = cmdName && /^[A-Za-z0-9_-]+$/.test(cmdName) ? cmdName : `cmd_${Date.now()}`;
	const fileName = `${safeName}.js`;
	const fullPath = path.join(ROOT_DIR, COMMANDS_RELDIR, fileName);
	const existed = fs.existsSync(fullPath);
	const oldContent = existed ? fs.readFileSync(fullPath, "utf8") : null;

	try {
		fs.writeFileSync(fullPath, code, "utf8");
		delete require.cache[require.resolve(fullPath)];
		let command = require(fullPath);

		// Mirai command: rewrite it as a self-contained GoatBot wrapper so it
		// keeps working after a restart, then load the wrapper.
		if (command && command.config && typeof command.run === "function" && typeof command.onStart !== "function") {
			fs.writeFileSync(fullPath, buildMiraiWrapper(code), "utf8");
			delete require.cache[require.resolve(fullPath)];
			command = require(fullPath);
		}

		const finalName = registerInstalledCommand(command, fullPath, ctx);
		return { ok: true, name: finalName, fileName };
	}
	catch (e) {
		try {
			delete require.cache[require.resolve(fullPath)];
		}
		catch (_) {}
		try {
			if (existed)
				fs.writeFileSync(fullPath, oldContent, "utf8");
			else if (fs.existsSync(fullPath))
				fs.unlinkSync(fullPath);
		}
		catch (_) {}
		return { ok: false, error: `Failed to install fetched code: ${e.message}` };
	}
}

// ---------- Listing helpers ----------

function listDir(dirAbs) {
	let names;
	try {
		names = fs.readdirSync(dirAbs);
	}
	catch (e) {
		return { entries: [], error: e.message };
	}

	const entries = names
		.filter(name => !name.startsWith(".") && !IGNORE_NAMES.has(name))
		.map(name => {
			const full = path.join(dirAbs, name);
			let stat;
			try {
				stat = fs.statSync(full);
			}
			catch (e) {
				return null;
			}
			return {
				name,
				isDir: stat.isDirectory(),
				isImage: !stat.isDirectory() && isImageFile(name)
			};
		})
		.filter(Boolean)
		.sort((a, b) => {
			if (a.isDir !== b.isDir)
				return a.isDir ? -1 : 1;
			return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
		});

	return { entries, error: null };
}

function instructions(lines) {
	let msg = "╭─✦    Options    ✦─╮\n";
	lines.forEach(l => (msg += `│ ${styleText(l)}\n`));
	msg += "╰───────────────────╯";
	return msg;
}

function totalPages(entriesLength) {
	return Math.max(1, Math.ceil(entriesLength / PAGE_SIZE));
}

function renderList(relDir, entries, titleOverride, page) {
	page = page || 1;
	const pages = totalPages(entries.length);
	if (page > pages)
		page = pages;
	if (page < 1)
		page = 1;

	const title = titleOverride || (relDir ? relDir.split("/").pop() : "root");
	let msg = `🗂️ 『 ${title} 』`;
	if (pages > 1)
		msg += ` (page ${page}/${pages})`;
	msg += "\n";

	const start = (page - 1) * PAGE_SIZE;
	const shown = entries.slice(start, start + PAGE_SIZE);
	shown.forEach((e, idx) => {
		const num = start + idx + 1;
		const branch = idx === shown.length - 1 ? "└" : "├";
		const icon = e.isDir ? "📂" : (e.isImage ? "🖼️" : "📄");
		msg += `${branch}${num}. ${icon} ${e.name}\n`;
	});
	if (entries.length === 0)
		msg += "『 empty 』\n";

	const hasFiles = shown.some(e => !e.isDir);
	const optLines = [];
	if (shown.length > 0)
		optLines.push("Reply a number to open");
	if (relDir)
		optLines.push("React 👍🏻 to go back");
	if (page < pages)
		optLines.push("React ➡️ for next page");
	if (page > 1)
		optLines.push("React ⬅️ for previous page");
	if (shown.length > 0)
		optLines.push("Reply \"d\" to delete");
	if (hasFiles)
		optLines.push("Reply \"r\" for raw links");

	msg += `\n${instructions(optLines)}`;
	return msg;
}

function editListMessage(api, state, newContent, newState) {
	try {
		api.editMessage(newContent, state.messageID);
	}
	catch (e) {}
	registerListState(state.messageID, newState);
}

function refreshPage(api, state, newPage) {
	const relDir = state.relDir || "";
	const entries = state.entries || [];
	const newContent = renderList(relDir, entries, state.titleOverride, newPage);
	editListMessage(api, state, newContent, {
		...state,
		page: newPage
	});
}

async function goBack(api, event, state) {
	const relDir = state.relDir || "";
	if (!relDir)
		return;

	const parent = relDir.includes("/") ? relDir.slice(0, relDir.lastIndexOf("/")) : "";
	const parentAbs = path.join(ROOT_DIR, parent);
	const { entries: parentEntries, error } = listDir(parentAbs);
	if (error)
		return api.sendMessage(`❌ Couldn't read that folder: ${error}`, event.threadID);

	const newContent = renderList(parent, parentEntries, null, 1);
	editListMessage(api, state, newContent, {
		author: state.author,
		relDir: parent,
		entries: parentEntries,
		page: 1
	});
}

function deleteOldPage(api, state) {
	const messageID = state?.messageID;
	if (!messageID)
		return;
	try {
		const result = api.unsendMessage(messageID);
		if (result && typeof result.catch === "function")
			result.catch(() => {});
	}
	catch (e) {}
	clearState(messageID);
}

async function uploadPaste(code) {
	const res = await axios.post(`${PASTEBIN_API}/api/paste`, { code }, { timeout: 30000 });
	if (res.data && res.data.url)
		return res.data.url;
	throw new Error("Upload failed - no valid link received.");
}

function pasteErrorDetail(e) {
	return e.response
		? `HTTP ${e.response.status}: ${JSON.stringify(e.response.data).slice(0, 300)}`
		: e.message;
}

// ---------- GoatBot exports ----------

module.exports = {
	config: {
		name: CMD_NAME,
		aliases: ["files", "fm"],
		version: "2.3.0",
		author: "rX",
		countDown: 5,
		role: 2,
		description: "Browse, view (with image preview), and delete files/folders across the bot's project. Supports pagination for large folders.",
		category: "system",
		guide: {
			en:
				"{pn} — show all files/folders in the commands folder\n" +
				"{pn} start <text> — filter files starting with text\n" +
				"{pn} ext <text> — filter files by extension\n" +
				"{pn} <text> — filter files containing text\n" +
				"{pn} -in — reply to a message containing a raw link to install it as a command and hot-reload\n" +
				"{pn} help — show this guide\n" +
				"Reply a number to open a folder or preview an image\n" +
				"React 👍🏻 on the listing to go up a level\n" +
				"React ➡️ / ⬅️ to page through large listings (100 per page)\n" +
				"Reply \"d 1,2,3\" to delete\n" +
				"Reply \"r 1,2,3\" to get paste links for those files"
		}
	},

	onReaction: async function ({ api, event, Reaction }) {
		if (!Reaction)
			return;
		if (String(event.userID) !== String(Reaction.author))
			return;
		if (Reaction.stage === "viewFile")
			return;

		const reactionIcon = (event.reaction || "").toString().toLowerCase();
		if (BACK_REACTIONS.some(r => reactionIcon === r.toLowerCase()))
			return goBack(api, event, Reaction);

		const entries = Reaction.entries || [];
		const pages = totalPages(entries.length);
		const currentPage = Reaction.page || 1;

		if (NEXT_REACTIONS.some(r => reactionIcon === r.toLowerCase())) {
			if (currentPage >= pages)
				return;
			return refreshPage(api, Reaction, currentPage + 1);
		}
		if (PREV_REACTIONS.some(r => reactionIcon === r.toLowerCase())) {
			if (currentPage <= 1)
				return;
			return refreshPage(api, Reaction, currentPage - 1);
		}
	},

	onReply: async function ({ api, event, Reply }) {
		if (!Reply || String(event.senderID) !== String(Reply.author))
			return;

		const body = (event.body || "").trim();

		if (Reply.stage === "viewFile") {
			if (!["r", "raw"].includes(body.toLowerCase()))
				return api.sendMessage("❌ Reply \"r\" to get a paste link, or ignore this message.", event.threadID, event.messageID);

			const abs = path.join(ROOT_DIR, Reply.filePath);
			let code;
			try {
				code = fs.readFileSync(abs, "utf8");
			}
			catch (e) {
				return api.sendMessage("❌ Couldn't read that file (it may have been deleted).", event.threadID, event.messageID);
			}

			try {
				const url = await uploadPaste(code);
				return api.sendMessage(`📄 File: ${path.basename(Reply.filePath)}\n🔗 ${url}`, event.threadID, event.messageID);
			}
			catch (e) {
				return api.sendMessage("❌ Upload failed: " + pasteErrorDetail(e), event.threadID, event.messageID);
			}
		}

		const relDir = Reply.relDir || "";
		const dirAbs = path.join(ROOT_DIR, relDir);
		const entries = Reply.entries || [];

		if (body.toLowerCase() === "back") {
			if (!relDir)
				return api.sendMessage("⚡️Already at the project root.", event.threadID, event.messageID);
			return goBack(api, event, Reply);
		}

		const deleteMatch = body.match(/^(?:d|delete)(?:\s+(.+))?$/i);
		if (deleteMatch) {
			let nums;
			if (deleteMatch[1]) {
				nums = deleteMatch[1].trim().split(/[\s,]+/).map(n => parseInt(n, 10));
			}
			else if (entries.length === 1) {
				nums = [1];
			}
			else {
				return api.sendMessage("❌ More than one item here — reply \"d 1,2,3\" with the number(s) to delete.", event.threadID, event.messageID);
			}

			const lines = [];
			for (const num of nums) {
				if (!Number.isInteger(num)) {
					lines.push(`❌ "${num}" invalid`);
					continue;
				}
				const target = entries[num - 1];
				if (!target) {
					lines.push(`❌ ${num} invalid`);
					continue;
				}
				const full = path.join(dirAbs, target.name);
				try {
					if (target.isDir)
						fs.rmSync(full, { recursive: true, force: true });
					else
						fs.unlinkSync(full);
					lines.push(`${target.isDir ? "📂" : "📄"} ${target.name} deleted`);
				}
				catch (err) {
					lines.push(`❌ Failed: ${target.name} (${err.message})`);
				}
			}
			return api.sendMessage(`⚡️Done:\n\n${lines.join("\n")}`, event.threadID, event.messageID);
		}

		const rawMatch = body.match(/^(?:r|raw)(?:\s+(.+))?$/i);
		if (rawMatch) {
			let nums;
			if (rawMatch[1]) {
				nums = rawMatch[1].trim().split(/[\s,]+/).map(n => parseInt(n, 10));
			}
			else if (entries.length === 1 && !entries[0].isDir) {
				nums = [1];
			}
			else if (entries.length === 1 && entries[0].isDir) {
				return api.sendMessage("❌ That's a folder — raw links only work for files.", event.threadID, event.messageID);
			}
			else {
				return api.sendMessage("❌ More than one item here — reply \"r 1,2,3\" with the number(s) for raw links.", event.threadID, event.messageID);
			}

			const fileLines = [];
			const resultLines = [];
			for (const num of nums) {
				if (!Number.isInteger(num)) {
					fileLines.push(`#${num}`);
					resultLines.push(`"${num}" invalid`);
					continue;
				}
				const target = entries[num - 1];
				if (!target) {
					fileLines.push(`#${num}`);
					resultLines.push(`${num} invalid`);
					continue;
				}
				if (target.isDir) {
					fileLines.push(target.name);
					resultLines.push(`${target.name} is a folder, skipped`);
					continue;
				}
				if (target.isImage) {
					fileLines.push(target.name);
					resultLines.push(`${target.name} is an image, skipped`);
					continue;
				}

				const full = path.join(dirAbs, target.name);
				let code;
				try {
					code = fs.readFileSync(full, "utf8");
				}
				catch (e) {
					fileLines.push(target.name);
					resultLines.push(`${target.name} couldn't be read`);
					continue;
				}

				try {
					const url = await uploadPaste(code);
					fileLines.push(target.name);
					resultLines.push(url);
				}
				catch (err) {
					fileLines.push(target.name);
					resultLines.push(`${target.name} upload failed: ${pasteErrorDetail(err)}`);
				}
			}

			let out = "╭─‣ File\n";
			fileLines.forEach(f => (out += `├‣ ${f}\n`));
			out += "╰────────────◊\n";
			resultLines.forEach(r => (out += `  • ${r}\n`));
			return api.sendMessage(out.trimEnd(), event.threadID, event.messageID);
		}

		const num = parseInt(body, 10);
		if (!Number.isInteger(num) || !entries[num - 1])
			return api.sendMessage("❌ Invalid reply. Send a number, react 👍🏻 to go back / ➡️⬅️ to page, or \"d 1,2,3\" / \"r 1,2,3\".", event.threadID, event.messageID);

		const entry = entries[num - 1];
		const entryAbs = path.join(dirAbs, entry.name);
		const newRelDir = relDir ? `${relDir}/${entry.name}` : entry.name;

		if (entry.isDir) {
			const { entries: subEntries, error } = listDir(entryAbs);
			if (error)
				return api.sendMessage(`❌ Couldn't read that folder: ${error}`, event.threadID, event.messageID);

			const info = await api.sendMessage(renderList(newRelDir, subEntries, null, 1), event.threadID);
			if (info?.messageID) {
				registerListState(info.messageID, {
					author: event.senderID,
					relDir: newRelDir,
					entries: subEntries,
					page: 1
				});
				deleteOldPage(api, Reply);
			}
			return info;
		}

		if (entry.isImage) {
			const info = await api.sendMessage(
				{ body: `🖼️ ${entry.name}`, attachment: fs.createReadStream(entryAbs) },
				event.threadID,
				event.messageID
			);
			deleteOldPage(api, Reply);
			return info;
		}

		const info = await api.sendMessage(
			`📄 ${entry.name}\n${instructions(["Reply \"r\" to get a paste link for this file", "Or use the delete command to remove it"])}`,
			event.threadID,
			event.messageID
		);
		if (info?.messageID) {
			registerReply(info.messageID, {
				author: event.senderID,
				stage: "viewFile",
				filePath: newRelDir
			});
			deleteOldPage(api, Reply);
		}
		return info;
	},

	onStart: async function (ctx) {
		const { api, event, args } = ctx;

		if (args[0] === "help") {
			return api.sendMessage(
				"How to use:\n\n" +
				"•start <text> — filter files starting with text\n" +
				"•ext <text> — filter files by extension\n" +
				"•<text> — filter files containing text\n" +
				"•(blank) — show all files/folders\n" +
				"•-in — reply to a message containing a raw link to install it as a command and hot-reload\n" +
				"•Reply a number to open a folder or preview an image\n" +
				"•React 👍🏻 on the listing to go up a level\n" +
				"•React ➡️ / ⬅️ to page through large listings (100 per page)\n" +
				"•Reply \"d 1,2,3\" to delete\n" +
				"•Reply \"r 1,2,3\" to get paste links for those files",
				event.threadID,
				event.messageID
			);
		}

		if (args[0] === "-in") {
			const quoted = event.messageReply;
			if (!quoted || !quoted.body)
				return api.sendMessage("❌ Reply to a message that contains a raw link with \"file -in\" to install it.", event.threadID, event.messageID);

			const url = extractUrl(quoted.body);
			if (!url)
				return api.sendMessage("❌ Couldn't find a link in that message.", event.threadID, event.messageID);

			let code;
			try {
				const res = await axios.get(url, {
					responseType: "text",
					transformResponse: [d => d],
					timeout: 30000
				});
				code = typeof res.data === "string" ? res.data : JSON.stringify(res.data);
			}
			catch (e) {
				const detail = e.response ? `HTTP ${e.response.status}` : e.message;
				return api.sendMessage(`❌ Couldn't fetch that link: ${detail}`, event.threadID, event.messageID);
			}

			if (!code || !code.trim())
				return api.sendMessage("❌ That link returned empty content.", event.threadID, event.messageID);

			const result = installCommandFromCode(code, ctx);
			if (!result.ok)
				return api.sendMessage(`❌ ${result.error}`, event.threadID, event.messageID);
			return api.sendMessage(`✅ Installed & reloaded: ${result.name} (${result.fileName})`, event.threadID, event.messageID);
		}

		const { entries: allEntries, error } = listDir(path.join(ROOT_DIR, COMMANDS_RELDIR));
		if (error)
			return api.sendMessage(`❌ Couldn't read the commands folder: ${error}`, event.threadID, event.messageID);

		let entries = allEntries;
		let key = "All files/folders in commands";

		if (args[0] === "start" && args[1]) {
			const word = args.slice(1).join(" ");
			entries = entries.filter(e => e.name.toLowerCase().startsWith(word.toLowerCase()));
			key = `Files starting with: ${word}`;
		}
		else if (args[0] === "ext" && args[1]) {
			const ext = args[1].startsWith(".") ? args[1] : `.${args[1]}`;
			entries = entries.filter(e => !e.isDir && path.extname(e.name).toLowerCase() === ext.toLowerCase());
			key = `Files ending with: ${ext}`;
		}
		else if (args[0]) {
			const word = args.join(" ");
			entries = entries.filter(e => e.name.toLowerCase().includes(word.toLowerCase()));
			key = `Files containing: ${word}`;
		}

		if (entries.length === 0)
			return api.sendMessage("⚡️No matching files/folders found.", event.threadID, event.messageID);

		const info = await api.sendMessage(renderList(COMMANDS_RELDIR, entries, key, 1), event.threadID);
		if (info?.messageID) {
			registerListState(info.messageID, {
				author: event.senderID,
				relDir: COMMANDS_RELDIR,
				entries,
				titleOverride: key,
				page: 1
			});
		}
		return info;
	}
};
