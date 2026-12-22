"use strict";

const express = require("express");

/**
 * Threads / Welcome / Leave / Rankup config — Developed by Toshiro Editz
 *
 * Note: the old dashboard also let you attach an image/file to the welcome,
 * leave and rankup messages. That path was wired to a Google Drive helper
 * (`global.utils.drive`) that was never actually configured anywhere in this
 * project (no drive.js, no credentials in config.json) — so it was already
 * broken/dead code before this rebuild. Only the text-message configuration
 * is kept here, with a live preview on the frontend.
 */
module.exports = function ({ threadsData, usersData }) {
	const router = express.Router();

	let deltaNext = 5;
	try { deltaNext = global.GoatBot.configCommands.rank.deltaNext || 5; } catch (_) { }
	const expToLevel = (exp, delta = deltaNext) => Math.floor((1 + Math.sqrt(1 + 8 * exp / delta)) / 2);

	function defaultWelcomeMessage() {
		return "‎𝐇𝐞𝐥𝐥𝐨 {userName}\n𝐖𝐞𝐥𝐜𝐨𝐦𝐞 𝐭𝐨 {threadName}\n𝐘𝐨𝐮'𝐫𝐞 𝐭𝐡𝐞 {memberCount} 𝐦𝐞𝐦𝐛𝐞𝐫 𝐨𝐧 𝐭𝐡𝐢𝐬 𝐠𝐫𝐨𝐮𝐩, 𝐩𝐥𝐞𝐚𝐬𝐞 𝐞𝐧𝐣𝐨𝐲 🎉";
	}

	function defaultLeaveMessage() {
		try {
			return global.GoatBot.configCommands.envEvents.leave.defaultLeaveMessage || "{userName} left the group";
		} catch (_) { return "{userName} left the group"; }
	}

	function renderPreview(template, ctx) {
		return String(template || "")
			.replace(/\{userName\}|\{userNameTag\}/g, ctx.userName || "John Doe")
			.replace(/\{threadName\}|\{boxName\}/g, ctx.threadName || "Sample Group")
			.replace(/\{memberCount\}/g, ctx.memberCount || 12)
			.replace(/\{type\}/g, ctx.type || "left")
			.replace(/\{time\}/g, ctx.time || "10:00 PM")
			.replace(/\{session\}/g, ctx.session || "evening")
			.replace(/\{oldRank\}/g, ctx.oldRank || 3)
			.replace(/\{currentRank\}/g, ctx.currentRank || 4);
	}

	router.get("/", async (req, res) => {
		try {
			const all = await threadsData.getAll();
			const threads = all
				.filter(t => t.threadID && String(t.threadID).length > 10)
				.map(t => ({
					threadID: t.threadID,
					threadName: t.threadName || "Unnamed thread",
					isGroup: !!(t.members && t.members.length > 2),
					memberCount: (t.members || []).length
				}))
				.sort((a, b) => a.threadName.localeCompare(b.threadName));
			res.json({ status: "success", threads });
		} catch (e) {
			res.status(500).json({ status: "error", message: e.message || String(e) });
		}
	});

	router.get("/leaderboard", async (req, res) => {
		try {
			const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), 100);
			const all = await usersData.getAll();
			const ranked = all
				.map(u => ({
					userID: u.userID,
					name: u.name || "Unknown",
					exp: Number(u.exp) || 0
				}))
				.sort((a, b) => b.exp - a.exp)
				.slice(0, limit)
				.map((u, i) => ({
					...u,
					rank: i + 1,
					level: expToLevel(u.exp),
					avatarUrl: `https://graph.facebook.com/${u.userID}/picture?width=100&height=100`
				}));
			res.json({ status: "success", deltaNext, leaderboard: ranked, total: all.length });
		} catch (e) {
			res.status(500).json({ status: "error", message: e.message || String(e) });
		}
	});

	router.get("/:threadID", async (req, res) => {
		try {
			const threadData = await threadsData.get(req.params.threadID);
			if (!threadData) return res.status(404).json({ status: "error", message: "Thread not found" });
			res.json({
				status: "success",
				threadID: threadData.threadID,
				threadName: threadData.threadName || "Unnamed thread",
				memberCount: (threadData.members || []).length,
				settings: threadData.settings || {},
				welcomeMessage: threadData.data?.welcomeMessage || "",
				defaultWelcomeMessage: defaultWelcomeMessage(),
				leaveMessage: threadData.data?.leaveMessage || "",
				defaultLeaveMessage: defaultLeaveMessage(),
				rankupMessage: threadData.data?.rankup?.message || ""
			});
		} catch (e) {
			res.status(500).json({ status: "error", message: e.message || String(e) });
		}
	});

	router.post("/:threadID/welcome", async (req, res) => {
		try {
			const { message, enable } = req.body || {};
			await threadsData.set(req.params.threadID, String(message || ""), "data.welcomeMessage");
			if (typeof enable === "boolean")
				await threadsData.set(req.params.threadID, enable, "settings.sendWelcomeMessage");
			res.json({ status: "success" });
		} catch (e) {
			res.status(500).json({ status: "error", message: e.message || String(e) });
		}
	});

	router.post("/:threadID/leave", async (req, res) => {
		try {
			const { message, enable } = req.body || {};
			await threadsData.set(req.params.threadID, String(message || ""), "data.leaveMessage");
			if (typeof enable === "boolean")
				await threadsData.set(req.params.threadID, enable, "settings.sendLeaveMessage");
			res.json({ status: "success" });
		} catch (e) {
			res.status(500).json({ status: "error", message: e.message || String(e) });
		}
	});

	router.post("/:threadID/rankup", async (req, res) => {
		try {
			const { message } = req.body || {};
			await threadsData.set(req.params.threadID, String(message || ""), "data.rankup.message");
			res.json({ status: "success" });
		} catch (e) {
			res.status(500).json({ status: "error", message: e.message || String(e) });
		}
	});

	router.post("/:threadID/preview", async (req, res) => {
		const { template, kind } = req.body || {};
		const threadData = await threadsData.get(req.params.threadID).catch(() => null);
		const ctx = {
			userName: "John Doe",
			threadName: threadData?.threadName || "Sample Group",
			memberCount: (threadData?.members || []).length || 12,
			type: "left",
			time: "10:00 PM",
			session: "evening",
			oldRank: 3,
			currentRank: 4
		};
		res.json({ status: "success", preview: renderPreview(template, ctx), kind });
	});

	return router;
};
