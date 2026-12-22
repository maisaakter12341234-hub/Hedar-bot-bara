"use strict";

/**
 * Dashboard auth — Developed by Toshiro Editz
 *
 * Replaces the old MongoDB/Passport register+login+email-verification system
 * with a single shared password, checked directly against config.json
 * (dashBoard.password). Logging in just marks the Express session as
 * authenticated; there are no user accounts.
 */

function requireAuth(req, res, next) {
	if (req.session && req.session.authed === true) return next();
	return res.status(401).json({ status: "error", error: "UNAUTHORIZED", message: "Please log in" });
}

module.exports = { requireAuth };
