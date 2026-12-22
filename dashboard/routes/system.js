"use strict";

const express = require("express");

/**
 * System control — Developed by Toshiro Editz
 * Bot status, dynamic branding, and Restart / Stop / Start.
 *
 * Restart = full process.exit(2). index.js (the supervisor) respawns Goat.js
 * as a brand new Node process, so any file edited via the dashboard (a
 * command, an event, anything) is picked up fresh.
 *
 * Stop / Start = soft pause/resume of just the Facebook MQTT listener
 * (global.GoatBot.controlPanel), set up in bot/login/login.js. The dashboard
 * itself keeps running either way, since it lives inside the same process.
 */
module.exports = function ({ threadsData, usersData }) {
	const router = express.Router();
	const { log } = global.utils;

	router.get("/status", async (req, res) => {
		const config = global.GoatBot.config;
		let fcaVersion = "unknown";
		try { fcaVersion = require("fca-toshiro/package.json").version; } catch (_) { }

		let totalThreads = 0, totalUsers = 0;
		try { totalThreads = (await threadsData.getAll()).length; } catch (_) { }
		try { totalUsers = (await usersData.getAll()).length; } catch (_) { }

		res.json({
			status: "success",
			botName: config.nickNameBot || "GoatBot",
			prefix: config.prefix,
			fcaVersion,
			running: global.GoatBot.botRunning !== false,
			hasControlPanel: !!global.GoatBot.controlPanel,
			botID: global.GoatBot.botID || null,
			uptimeSeconds: Math.floor(process.uptime()),
			totalThreads,
			totalUsers,
			nodeVersion: process.version
		});
	});

	router.post("/restart", (req, res) => {
		log.info("DASHBOARD", `Restart requested by dashboard (${req.ip})`);
		res.json({ status: "success", message: "Restarting the bot process..." });
		setTimeout(() => process.exit(2), 600);
	});

	router.post("/stop", async (req, res) => {
		const panel = global.GoatBot.controlPanel;
		if (!panel) return res.status(503).json({ status: "error", message: "Control panel is not ready yet, try again in a moment" });
		try {
			const changed = await panel.stop();
			log.info("DASHBOARD", `Bot ${changed ? "stopped" : "was already stopped"} from dashboard (${req.ip})`);
			res.json({ status: "success", running: false, changed });
		} catch (e) {
			res.status(500).json({ status: "error", message: e.message || String(e) });
		}
	});

	router.post("/start", async (req, res) => {
		const panel = global.GoatBot.controlPanel;
		if (!panel) return res.status(503).json({ status: "error", message: "Control panel is not ready yet, try again in a moment" });
		try {
			const changed = await panel.start();
			log.info("DASHBOARD", `Bot ${changed ? "started" : "was already running"} from dashboard (${req.ip})`);
			res.json({ status: "success", running: true, changed });
		} catch (e) {
			res.status(500).json({ status: "error", message: e.message || String(e) });
		}
	});

	return router;
};
