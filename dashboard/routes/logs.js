"use strict";

const express = require("express");
const logBuffer = require("../../logger/logBuffer.js");

/**
 * Live Logs — Developed by Toshiro Editz
 * Streams whatever is written to stdout/stderr (captured by
 * logger/logBuffer.js, patched in from Goat.js) over Server-Sent Events.
 */
module.exports = function () {
	const router = express.Router();

	router.get("/recent", (req, res) => {
		res.json({ status: "success", lines: logBuffer.buffer });
	});

	router.get("/stream", (req, res) => {
		res.writeHead(200, {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache",
			Connection: "keep-alive"
		});
		res.write("\n");

		const send = (entry) => res.write(`data: ${JSON.stringify(entry)}\n\n`);
		const onLine = (entry) => { try { send(entry); } catch (_) { } };

		logBuffer.emitter.on("line", onLine);
		const keepAlive = setInterval(() => { try { res.write(":ping\n\n"); } catch (_) { } }, 25000);

		req.on("close", () => {
			clearInterval(keepAlive);
			logBuffer.emitter.off("line", onLine);
		});
	});

	return router;
};
