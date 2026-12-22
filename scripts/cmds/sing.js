"use strict";

// `!sing <song name>` — search the Facebook music catalogue and send the whole
// track as an audio attachment (the old `!music` behaviour).
//
// The previous implementation searched YouTube and downloaded through an
// external converter API; this one uses the same catalogue + download path as
// the `music` command (utils/musicAudio.js), so it works with the bot's own
// cookies and needs no third-party service.

const PREFIX_SYMBOL = "🎵";
const SEARCH_LIMIT = 50;
// Below this a match is a guess, so the closest few are offered as a pick list.
const CONFIDENT_MATCH_SCORE = 0.6;

const {
	MIN_MATCH_SCORE,
	matchScore,
	PICK_TTL_MS,
	PICK_DEFAULT,
	findBestTrack,
	formatTrack,
	parsePick,
	clampCount,
	pickStore,
	pickKey,
	prunePicks,
	sendTrackAudio,
	sendText,
	searchTracks,
	describeSearchError
} = require("../../utils/musicAudio");

function reactTo(api, messageID, emoji) {
	try {
		Promise.resolve(api.setMessageReaction(emoji, messageID, () => { }, true)).catch(() => { });
	} catch (_) { }
}

module.exports.config = {
	name: "sing",
	aliases: ["song"],
	premium: false,
	version: "5.0.0",
	hasPermssion: 0,
	credits: "rX",
	description: "Gaaner naam dile puro gaan audio hishebe pathabe. -N dile N ta result dekhiye pick korte bolbe",
	commandCategory: "music",
	usages: "<song name> | <song name> -5",
	cooldowns: 5,
	prefix: true
};

module.exports.run = async function ({ api, event, args }) {
	const { threadID, messageID } = event;

	if (typeof api.searchMusic !== "function") {
		return sendText(api, 
			"⚠️ Music API not loaded. Check that includes/metachat/plugins/searchMusic.js exists.",
			threadID,
			messageID
		);
	}

	let resultMode = false;
	let countGiven = false;
	let resultCount = PICK_DEFAULT;
	const words = [];
	for (const raw of args) {
		const arg = String(raw);
		if (/^-r$/i.test(arg)) { resultMode = true; continue; }
		let m = arg.match(/^-r(\d{1,2})$/i);
		if (m) { resultMode = true; resultCount = clampCount(Number(m[1])); continue; }
		m = arg.match(/^-(\d{1,2})$/);
		if (m) { countGiven = true; resultCount = clampCount(Number(m[1])); continue; }
		words.push(arg);
	}
	if (countGiven) resultMode = true;
	const query = words.join(" ").trim();

	if (!query) {
		return api.sendMessage(
			`${PREFIX_SYMBOL} Sing\n\n` +
			`!sing <song name> → puro gaan audio hishebe pathabe\n` +
			`!sing <song name> -5 → 5 ta result dekhiye, pick korle audio\n\n` +
			`Example:\n !sing believer\n !sing shape of you -5`,
			threadID,
			messageID
		);
	}

	reactTo(api, messageID, "⏳");

	let tracks;
	try {
		tracks = await searchTracks(api, query, SEARCH_LIMIT);
	} catch (err) {
		reactTo(api, messageID, "❌");
		return sendText(api, `❌ ${describeSearchError(err)}`, threadID, messageID);
	}

	if (!tracks || !tracks.length) {
		reactTo(api, messageID, "❌");
		return sendText(api, `❌ No songs found for "${query}". Try the full song name, or "!sing ${query} -5" to pick from a list.`, threadID, messageID);
	}

	// Numbered result list; the selection arrives as a reply (handleEvent).
	const sendPickList = async (listTracks, limit, title) => {
		const picks = [];
		const seen = new Set();
		for (const track of listTracks) {
			if (!track || !track.title) continue;
			const key = `${String(track.title).toLowerCase()}|${String(track.artist || "").toLowerCase()}`;
			if (seen.has(key)) continue;
			seen.add(key);
			picks.push(track);
			if (picks.length >= limit) break;
		}
		if (!picks.length) {
			reactTo(api, messageID, "❌");
			return sendText(api, `❌ No songs found for "${query}". Try the full song name, or "!sing ${query} -5" to pick from a list.`, threadID, messageID);
		}

		const listText =
			`${PREFIX_SYMBOL} ${title || `Sing: "${query}"`}\n\n` +
			picks.map((track, i) => formatTrack(track, i + 1)).join("\n") +
			`\n\nReply to this message with a number (1-${picks.length}) — it will be sent as audio.`;

		let info = null;
		try {
			info = await api.sendMessage(listText, threadID);
		} catch (err) {
			reactTo(api, messageID, "❌");
			return sendText(api, `❌ Result list send failed: ${err.message || err}`, threadID, messageID);
		}

		const store = pickStore("sing");
		prunePicks(store);
		store.set(pickKey(threadID, event.senderID), {
			threadID: String(threadID),
			senderID: String(event.senderID),
			tracks: picks,
			listMessageID: info && info.messageID ? String(info.messageID) : null,
			createdAt: Date.now()
		});
		reactTo(api, messageID, "🎵");
		return info;
	};

	// -N: show a numbered result list and wait for the user to pick one.
	if (resultMode) {
		return sendPickList(tracks, resultCount);
	}

	const ranked = tracks
		.slice(0, SEARCH_LIMIT)
		.map(track => ({ track, score: matchScore(track, query) }))
		.sort((a, b) => b.score - a.score)
		.map(entry => entry.track);
	const { best, bestScore } = findBestTrack(ranked, query);

	// Never send a loosely related catalogue track as if it were the request.
	if (!best || bestScore < MIN_MATCH_SCORE) {
		reactTo(api, messageID, "❌");
		const suggestions = ranked.slice(0, 3)
			.map(t => `• ${t.title}${t.artist && t.artist !== "Unknown artist" ? ` — ${t.artist}` : ""}`)
			.join("\n");
		return sendText(api,
			`❌ No close match for "${query}".` +
			(suggestions ? `\n\nClosest results:\n${suggestions}` : ""),
			threadID,
			messageID
		);
	}

	// Close but not convincing: offer the closest few instead of guessing.
	if (bestScore < CONFIDENT_MATCH_SCORE) {
		return sendPickList(ranked, 3, `Closest matches for "${query}"`);
	}

	try {
		const info = await sendTrackAudio(api, threadID, best, event.senderID, messageID);
		reactTo(api, messageID, "🎵");
		if (info && info.acked === false) {
			return sendText(api, "⚠️ Sent, but Facebook did not confirm it — if it is not in the chat, try again.", threadID, messageID);
		}
		return info;
	} catch (err) {
		reactTo(api, messageID, "❌");
		return sendText(api, `❌ Download/send failed: ${err.message || err}`, threadID, messageID);
	}
};

// Reply handler for the `-N` result lists. The loader registers this module in
// global.client.eventRegistered because it exports handleEvent.
module.exports.handleEvent = async function ({ event, api }) {
	try {
		if (!event || !event.body || !event.threadID || !event.senderID) return;
		const threadID = String(event.threadID);
		const senderID = String(event.senderID);
		const text = String(event.body).trim();
		if (!text) return;

		const store = pickStore("sing");
		prunePicks(store);

		const replyID = event.messageReply && event.messageReply.messageID;
		let entry = null;
		if (replyID) {
			for (const candidate of store.values()) {
				if (candidate.listMessageID && candidate.listMessageID === String(replyID)) {
					entry = candidate;
					break;
				}
			}
		}
		// A bare number from the requester also selects, so the flow still works
		// when the list message id was not confirmed by the send ack.
		if (!entry) {
			const pending = store.get(pickKey(threadID, senderID));
			if (pending && parsePick(text) !== null) entry = pending;
		}
		if (!entry) return;
		if (entry.senderID !== senderID) return;

		const key = pickKey(entry.threadID, entry.senderID);
		if (Date.now() - entry.createdAt > PICK_TTL_MS) {
			store.delete(key);
			return;
		}

		if (/^(cancel|0)$/i.test(text)) {
			store.delete(key);
			return sendText(api, "❌ Sing pick cancelled.", threadID, event.messageID);
		}

		const pick = parsePick(text);
		if (pick === null) return;
		if (pick < 1 || pick > entry.tracks.length) {
			return sendText(api, 
				`❌ Reply with a number between 1 and ${entry.tracks.length}.`,
				threadID,
				event.messageID
			);
		}

		store.delete(key);
		reactTo(api, event.messageID, "⏳");
		try {
			const info = await sendTrackAudio(api, entry.threadID, entry.tracks[pick - 1], senderID, event.messageID);
			reactTo(api, event.messageID, "🎵");
			if (info && info.acked === false) {
				return sendText(api, "⚠️ Sent, but Facebook did not confirm it — if it is not in the chat, try again.", threadID, event.messageID);
			}
			return info;
		} catch (err) {
			reactTo(api, event.messageID, "❌");
			return sendText(api, `❌ Download/send failed: ${err.message || err}`, threadID, event.messageID);
		}
	} catch (err) {
		// handleCommandEvent calls handleEvent without awaiting; a rejection here
		// must never surface as an unhandled promise rejection.
	}
};
