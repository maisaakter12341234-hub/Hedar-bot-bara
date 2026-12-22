"use strict";

const express = require("express");
const app = express();
const fileUpload = require("express-fileupload");
const rateLimit = require("express-rate-limit");
const fs = require("fs-extra");
const session = require("express-session");
const http = require("http");
const path = require("path");
const server = http.createServer(app);

/**
 * ToshiroBot Dashboard — full rebuild, Developed by Toshiro Editz
 *
 * Plain HTML/CSS/JS frontend (served as static files from dashboard/public),
 * a single shared-password login (checked straight against
 * config.json -> dashBoard.password, no accounts/DB), and a small JSON API:
 *   /api/system/*    bot status, dynamic branding, restart / stop / start
 *   /api/threads/*   per-thread welcome/leave/rankup config + leaderboard
 *   /api/commands/*  view/edit command & event source files
 *   /api/files/*     general file manager (existing, reused as-is)
 *   /api/logs/*      live console output (SSE)
 *
 * All existing features (welcome/leave/rankup/thread settings) are kept —
 * this is a visual + structural renewal, not a feature removal.
 */
module.exports = async (api) => {
	if (!api)
		await require("./connectDB.js")();

	const { utils } = global;
	const { config } = global.GoatBot;
	const { threadsData, usersData } = global.db;
	const { log } = utils;

	app.use(express.json({ limit: "6mb" }));
	app.use(express.urlencoded({ extended: true, limit: "6mb" }));

	// ----------------------- session ----------------------- //
	const sessionSecretFile = `${process.cwd()}/.session_secret`;
	const sessionSecret = fs.existsSync(sessionSecretFile)
		? fs.readFileSync(sessionSecretFile, "utf8").trim()
		: (() => {
			const secret = utils.randomString(64);
			fs.writeFileSync(sessionSecretFile, secret);
			return secret;
		})();
	const sessionStore = new session.MemoryStore();
	setInterval(() => {
		sessionStore.all((err, sessions) => {
			if (err || !sessions) return;
			const now = Date.now();
			Object.keys(sessions).forEach(sid => {
				const expires = sessions[sid]?.cookie?.expires;
				if (expires && new Date(expires).getTime() < now)
					sessionStore.destroy(sid, () => { });
			});
		});
	}, 60 * 60 * 1000);

	app.use(session({
		secret: sessionSecret,
		resave: false,
		saveUninitialized: false,
		store: sessionStore,
		cookie: {
			secure: false,
			httpOnly: true,
			maxAge: 1000 * 60 * 60 * 24 * 7 // 7 days
		}
	}));

	app.use(fileUpload({ limits: { fileSize: 60 * 1024 * 1024 } }));

	// --------------------- rate limiting --------------------- //
	const loginLimiter = rateLimit({
		windowMs: 5 * 60 * 1000,
		max: 20,
		handler: (req, res) => res.status(429).json({ status: "error", message: "Too many login attempts, try again later" })
	});

	// ----------------------- auth ----------------------- //
	const { requireAuth } = require("./middleware/auth.js");

	app.post("/api/login", loginLimiter, (req, res) => {
		const { password } = req.body || {};
		const realPassword = config.dashBoard && config.dashBoard.password;
		if (!realPassword)
			return res.status(500).json({ status: "error", message: "No dashboard password is set in config.json (dashBoard.password)" });
		if (typeof password !== "string" || password !== realPassword)
			return res.status(401).json({ status: "error", message: "Wrong password" });
		req.session.authed = true;
		res.json({ status: "success" });
	});

	app.post("/api/logout", (req, res) => {
		req.session.destroy(() => res.json({ status: "success" }));
	});

	app.get("/api/me", (req, res) => {
		res.json({
			status: "success",
			authed: !!(req.session && req.session.authed === true),
			botName: config.nickNameBot || "GoatBot"
		});
	});

	// everything else under /api requires login
	app.use("/api", requireAuth);

	app.use("/api/system", require("./routes/system.js")({ threadsData, usersData }));
	app.use("/api/threads", require("./routes/threads.js")({ threadsData, usersData }));
	app.use("/api/commands", require("./routes/commands.js")());
	app.use("/api/files", require("./routes/files.js")());
	app.use("/api/logs", require("./routes/logs.js")());

	// Legacy endpoint some older hosting setups still ping
	app.get("/health", (req, res) => res.status(200).json({ status: "ok", uptime: process.uptime() }));
	app.get("/uptime", (req, res, next) => global.responseUptimeCurrent ? global.responseUptimeCurrent(req, res) : next());

	// ----------------------- static frontend ----------------------- //
	const publicDir = path.join(__dirname, "public");
	app.use(express.static(publicDir));
	app.get("*", (req, res) => {
		res.status(404).sendFile(path.join(publicDir, "404.html"), err => {
			if (err) res.status(404).send("Not found");
		});
	});

	const PORT = process.env.PORT || config.dashBoard.port || config.serverUptime.port || 3001;
	const replitDomain = process.env.REPLIT_DOMAINS?.split(",")[0];
	const dashBoardUrl = replitDomain
		? `https://${replitDomain}`
		: process.env.API_SERVER_EXTERNAL == "https://api.glitch.com"
			? `https://${process.env.PROJECT_DOMAIN}.glitch.me`
			: `http://localhost:${PORT}`;
	await server.listen(PORT);
	log.info("DASHBOARD", `ToshiroBot Dashboard is running: ${dashBoardUrl}`);
	if (config.serverUptime.socket.enable == true)
		require("../bot/login/socketIO.js")(server);
};
