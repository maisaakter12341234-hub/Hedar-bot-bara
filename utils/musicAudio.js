"use strict";

// Shared helpers for the Facebook music catalogue sing command.
// The supplied sing.js expects this module at ../../utils/musicAudio.

const axios = require("axios");
const fs = require("fs");
const os = require("os");
const path = require("path");

const MIN_MATCH_SCORE = 0.35;
const PICK_TTL_MS = 5 * 60 * 1000;
const PICK_DEFAULT = 5;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

function normalizeText(value) {
	return String(value || "")
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/&/g, " and ")
		.replace(/[^a-z0-9\u0980-\u09ff]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function tokens(value) {
	return normalizeText(value).split(" ").filter(Boolean);
}

function tokenF1(queryTokens, targetTokens) {
	if (!queryTokens.length || !targetTokens.length)
		return 0;
	const target = new Set(targetTokens);
	const matched = queryTokens.filter(token => target.has(token)).length;
	if (!matched)
		return 0;
	const precision = matched / targetTokens.length;
	const recall = matched / queryTokens.length;
	return (2 * precision * recall) / (precision + recall);
}

function matchScore(track, query) {
	if (!track || !query)
		return 0;

	const q = normalizeText(query);
	const title = normalizeText(track.title);
	const artist = normalizeText(track.artist);
	const combined = normalizeText(`${track.title || ""} ${track.artist || ""}`);
	const reverseCombined = normalizeText(`${track.artist || ""} ${track.title || ""}`);
	if (!q || !title)
		return 0;

	const qTokens = tokens(q);
	const titleTokens = tokens(title);
	const combinedTokens = tokens(combined);
	const extraTitleTokens = titleTokens.filter(token => !qTokens.includes(token));
	const harmlessExtra = new Set(["feat", "ft", "featuring", "official", "audio", "video", "song", "lyrics", "lyric", "full", "hd"]);
	const onlyHarmlessExtra = extraTitleTokens.every(token => harmlessExtra.has(token));

	let score = 0;
	if (title === q || combined === q || reverseCombined === q)
		score = 1;
	else if (title.startsWith(q) && onlyHarmlessExtra)
		score = 0.92;
	else if (title.includes(q) && onlyHarmlessExtra)
		score = 0.88;
	else if (combined.startsWith(q) || reverseCombined.startsWith(q) || combined.includes(q) || reverseCombined.includes(q)) {
		// The full query appears, but the title has meaningful extra words
		// (for example "criminal" -> "Criminal Elements"). Do not send it
		// directly as if it were the requested song; let sing show a list
		// or a better YouTube fallback result win instead.
		score = 0.58;
	}
	else {
		const titleScore = tokenF1(qTokens, titleTokens);
		const combinedScore = tokenF1(qTokens, combinedTokens);
		const matched = qTokens.filter(token => combinedTokens.includes(token)).length;
		const recall = qTokens.length ? matched / qTokens.length : 0;
		const precision = combinedTokens.length ? matched / combinedTokens.length : 0;
		const artistBonus = artist && qTokens.some(token => tokens(artist).includes(token)) ? 0.05 : 0;
		score = Math.max(titleScore, combinedScore * 0.95, recall * 0.65 + precision * 0.2) + artistBonus;
		// Partial-token matches are suggestions, not confident direct sends.
		if (recall < 1)
			score = Math.min(score, 0.58);
	}

	const versionWords = ["live", "remix", "cover", "karaoke", "instrumental", "sped", "slowed", "reverb", "nightcore"];
	if (versionWords.some(word => titleTokens.includes(word) && !qTokens.includes(word)))
		score *= 0.75;

	return Math.max(0, Math.min(1, score));
}

function findBestTrack(tracks, query) {
	let best = null;
	let bestScore = 0;
	for (const track of tracks || []) {
		const score = matchScore(track, query);
		if (score > bestScore) {
			best = track;
			bestScore = score;
		}
	}
	return { best, bestScore };
}

function formatDuration(track) {
	if (track?.duration && typeof track.duration === "string" && track.duration !== "0:00")
		return track.duration;
	const ms = Number(track?.durationMs || track?.duration_ms || 0);
	if (!Number.isFinite(ms) || ms <= 0)
		return "";
	const total = Math.round(ms / 1000);
	return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function formatTrack(track, index) {
	const title = track?.title || "Unknown title";
	const artist = track?.artist && track.artist !== "Unknown artist" ? ` — ${track.artist}` : "";
	const duration = formatDuration(track);
	return `${index}. ${title}${artist}${duration ? ` (${duration})` : ""}`;
}

function parsePick(text) {
	const value = String(text || "").trim();
	if (!/^\d{1,2}$/.test(value))
		return null;
	return Number(value);
}

function clampCount(value) {
	const count = Number(value);
	if (!Number.isFinite(count))
		return PICK_DEFAULT;
	return Math.min(10, Math.max(1, Math.floor(count)));
}

function pickStore(name) {
	if (!global.__musicPickStores)
		global.__musicPickStores = new Map();
	if (!global.__musicPickStores.has(name))
		global.__musicPickStores.set(name, new Map());
	return global.__musicPickStores.get(name);
}

function pickKey(threadID, senderID) {
	return `${String(threadID)}:${String(senderID)}`;
}

function prunePicks(store) {
	const now = Date.now();
	for (const [key, entry] of store.entries()) {
		if (!entry || now - Number(entry.createdAt || 0) > PICK_TTL_MS)
			store.delete(key);
	}
}

function sendText(api, text, threadID, messageID) {
	return api.sendMessage(text, threadID, messageID);
}

async function searchYouTubeTracks(query, limit) {
	try {
		const yts = require("yt-search");
		const result = await yts(query);
		const videos = Array.isArray(result?.videos) ? result.videos : [];
		return videos.slice(0, limit).map(video => ({
			id: video.videoId || video.url,
			title: video.title || "Unknown title",
			artist: video.author?.name || "Unknown artist",
			duration: video.timestamp || "",
			durationMs: Number(video.seconds || 0) * 1000,
			image: video.thumbnail || null,
			audioUrl: video.url,
			youtubeUrl: video.url,
			source: "youtube"
		})).filter(track => track.title && track.audioUrl);
	}
	catch (err) {
		console.log("sing: YouTube fallback search failed:", err?.message || err);
		return [];
	}
}

async function searchTracks(api, query, limit) {
	if (!api || typeof api.searchMusic !== "function")
		throw new Error("Music API not loaded. Check that fca/metachat/plugins/searchMusic.js exists.");

	console.log(`sing: searching Facebook catalogue for "${query}"`);
	let timer;
	try {
		var tracks = await Promise.race([
			api.searchMusic(query, { limit }),
			new Promise((_, reject) => {
				timer = setTimeout(() => reject(new Error("Music search timeout")), 30000);
			})
		]);
	}
	finally {
		clearTimeout(timer);
	}
	const results = Array.isArray(tracks) ? tracks.filter(track => track && track.title && track.audioUrl) : [];
	console.log(`sing: found ${results.length} catalogue result(s) for "${query}"`);
	const { bestScore } = findBestTrack(results, query);
	if (results.length && bestScore >= 0.85)
		return results;

	// Facebook's catalogue returns zero for some names (for example
	// "akash" and "tanver even Akash" in the 2026-12-19 logs) and loose
	// wrong matches for others ("criminal" -> "Criminal Elements",
	// "tum bin" -> "Bin Tere"). Merge YouTube results whenever the
	// catalogue has no confident exact match, so the right title can win.
	console.log(`sing: catalogue best score ${bestScore.toFixed(2)} for "${query}", trying YouTube fallback`);
	const youtubeResults = await searchYouTubeTracks(query, limit);
	console.log(`sing: found ${youtubeResults.length} YouTube fallback result(s) for "${query}"`);
	if (!youtubeResults.length)
		return results;

	const seen = new Set();
	return [...results, ...youtubeResults].filter(track => {
		const key = `${normalizeText(track.title)}|${normalizeText(track.artist)}`;
		if (seen.has(key))
			return false;
		seen.add(key);
		return true;
	});
}

function describeSearchError(err) {
	if (err?.error === "RATE_LIMITED" || /rate.?limit/i.test(String(err?.message || err || "")))
		return "Facebook is rate limiting music search right now, please try again in a few minutes.";
	if (/timeout/i.test(String(err?.message || err || "")))
		return "Music search timed out, please try again.";
	return err?.error || err?.message || String(err || "Music search failed.");
}

function audioExtension(track, contentType) {
	const type = String(contentType || "").toLowerCase();
	if (type.includes("mp4") || type.includes("m4a"))
		return ".m4a";
	if (type.includes("ogg"))
		return ".ogg";
	if (type.includes("wav"))
		return ".wav";
	try {
		const pathname = new URL(track.audioUrl).pathname.toLowerCase();
		const ext = path.extname(pathname);
		if ([".mp3", ".m4a", ".ogg", ".wav", ".aac"].includes(ext))
			return ext;
	}
	catch (_) {}
	return ".mp3";
}

function contentTypeForExtension(ext) {
	if (ext === ".m4a" || ext === ".aac")
		return "audio/mp4";
	if (ext === ".ogg")
		return "audio/ogg";
	if (ext === ".wav")
		return "audio/wav";
	return "audio/mpeg";
}

const COBALT_INSTANCES = [
	"https://lime.clxxped.lol", "https://cobaltapi.squair.xyz",
	"https://nuko-c.meowing.de", "https://api.cobalt.liubquanti.click",
	"https://cobaltapi.kittycat.boo", "https://fox.kittycat.boo",
	"https://dog.kittycat.boo", "https://melon.clxxped.lol",
	"https://grapefruit.clxxped.lol", "https://api.dl.woof.monster",
	"https://api.qwkuns.me", "https://cobaltapi.cjs.nz",
	"https://subito-c.meowing.de", "https://cobalt.alpha.wolfy.love",
	"https://api.cobalt.blackcat.sweeux.org", "https://cobalt.omega.wolfy.love"
];

function makeTempPath(ext) {
	const dir = path.join(os.tmpdir(), "ex-music");
	fs.mkdirSync(dir, { recursive: true });
	return path.join(dir, `sing_${Date.now()}_${Math.random().toString(16).slice(2)}${ext}`);
}

function streamToFile(stream, filePath) {
	return new Promise((resolve, reject) => {
		const out = fs.createWriteStream(filePath);
		let downloaded = 0;
		let settled = false;
		const fail = err => {
			if (settled)
				return;
			settled = true;
			try { stream.destroy(); } catch (_) {}
			try { out.destroy(); } catch (_) {}
			reject(err);
		};
		stream.on("data", chunk => {
			downloaded += chunk.length;
			if (downloaded > MAX_AUDIO_BYTES)
				fail(new Error("Audio is too large to send (max 25MB)."));
		});
		stream.on("error", fail);
		out.on("error", fail);
		out.on("finish", () => {
			if (settled)
				return;
			settled = true;
			resolve();
		});
		stream.pipe(out);
	});
}

async function cobaltAudio(url, filePath) {
	const attempt = async base => {
		const { data } = await axios.post(base + "/",
			{ url, downloadMode: "audio", audioFormat: "mp3", filenameStyle: "basic" },
			{ timeout: 25000, headers: { Accept: "application/json", "Content-Type": "application/json" } });
		if (data && (data.status === "tunnel" || data.status === "redirect") && data.url)
			return data.url;
		throw new Error(`cobalt ${base}: ${data?.status || "no url"}`);
	};

	let lastError = null;
	for (let i = 0; i < COBALT_INSTANCES.length; i += 8) {
		try {
			const downloadUrl = await Promise.any(COBALT_INSTANCES.slice(i, i + 8).map(attempt));
			const response = await axios.get(downloadUrl, { responseType: "stream", timeout: 120000 });
			await streamToFile(response.data, filePath);
			return;
		}
		catch (err) {
			lastError = err?.errors?.[0] || err;
		}
	}
	throw lastError || new Error("cobalt failed");
}

async function ytdlAudio(url, filePath) {
	const ytdl = require("@distube/ytdl-core");
	const info = await ytdl.getInfo(url);
	const format = ytdl.chooseFormat(info.formats, {
		quality: "highestaudio",
		filter: "audioonly"
	});
	await streamToFile(ytdl.downloadFromInfo(info, { format }), filePath);
}

async function downloadYouTubeTrack(track) {
	const url = track.youtubeUrl || track.audioUrl;
	const ext = ".mp3";
	const filePath = makeTempPath(ext);
	try {
		await cobaltAudio(url, filePath);
	}
	catch (cobaltError) {
		console.log("sing: cobalt fallback failed, trying ytdl:", cobaltError?.message || cobaltError);
		await ytdlAudio(url, filePath);
	}
	const stat = fs.statSync(filePath);
	if (!stat.size) {
		try { fs.unlinkSync(filePath); } catch (_) {}
		throw new Error("Downloaded audio was empty.");
	}
	return { filePath, ext, size: stat.size };
}

async function downloadTrack(track) {
	if (!track?.audioUrl)
		throw new Error("This track has no playable audio URL.");
	if (track.youtubeUrl || /youtu\.?be/.test(track.audioUrl))
		return downloadYouTubeTrack(track);

	const response = await axios.get(track.audioUrl, {
		responseType: "stream",
		timeout: 120000,
		maxRedirects: 5,
		headers: {
			"User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36",
			Referer: "https://www.facebook.com/"
		}
	});

	const ext = audioExtension(track, response.headers?.["content-type"]);
	const dir = path.join(os.tmpdir(), "ex-music");
	fs.mkdirSync(dir, { recursive: true });
	const filePath = path.join(dir, `sing_${Date.now()}_${Math.random().toString(16).slice(2)}${ext}`);

	await new Promise((resolve, reject) => {
		const out = fs.createWriteStream(filePath);
		let downloaded = 0;
		let settled = false;
		const fail = err => {
			if (settled)
				return;
			settled = true;
			try { response.data.destroy(); } catch (_) {}
			try { out.destroy(); } catch (_) {}
			reject(err);
		};
		response.data.on("data", chunk => {
			downloaded += chunk.length;
			if (downloaded > MAX_AUDIO_BYTES)
				fail(new Error("Audio is too large to send (max 25MB)."));
		});
		response.data.on("error", fail);
		out.on("error", fail);
		out.on("finish", () => {
			if (settled)
				return;
			settled = true;
			resolve();
		});
		response.data.pipe(out);
	});

	const stat = fs.statSync(filePath);
	if (!stat.size) {
		try { fs.unlinkSync(filePath); } catch (_) {}
		throw new Error("Downloaded audio was empty.");
	}
	return { filePath, ext, size: stat.size };
}

async function sendTrackAudio(api, threadID, track, senderID, replyToMessageID) {
	const title = track?.title || "Unknown title";
	const artist = track?.artist && track.artist !== "Unknown artist" ? track.artist : "Unknown artist";
	const duration = formatDuration(track);
	const caption = `🎵 ${title}\n👤 ${artist}${duration ? `\n⏱️ ${duration}` : ""}`;
	let downloaded = null;

	try {
		downloaded = await downloadTrack(track);
		console.log(`sing: downloaded "${title}" (${(downloaded.size / 1024 / 1024).toFixed(2)} MB)`);

		let lastError = null;
		for (let attempt = 1; attempt <= 2; attempt++) {
			try {
				// metachat sendMessage can swallow an attachment-upload failure,
				// so test the upload first and retry before giving up.
				if (typeof api.uploadAttachment === "function") {
					const testStream = fs.createReadStream(downloaded.filePath);
					testStream._contentType = contentTypeForExtension(downloaded.ext);
					await api.uploadAttachment(testStream);
				}
				const stream = fs.createReadStream(downloaded.filePath);
				stream._contentType = contentTypeForExtension(downloaded.ext);
				const info = await api.sendMessage(
					{ body: caption, attachment: stream },
					threadID,
					replyToMessageID
				);
				console.log(`sing: audio sent "${title}"`);
				return {
					...(info || {}),
					messageID: info?.messageID,
					threadID,
					acked: Boolean(info?.messageID)
				};
			}
			catch (err) {
				lastError = err;
				console.log(`sing: audio upload attempt ${attempt} failed:`, err?.error || err?.message || err);
				if (attempt === 1)
					await new Promise(resolve => setTimeout(resolve, 2000));
			}
		}

		console.log("sing: audio upload failed, sending direct link:", lastError?.error || lastError?.message || lastError);
		const info = await sendText(
			api,
			`${caption}\n⬇️ Download link:\n${track.audioUrl}`,
			threadID,
			replyToMessageID
		);
		return {
			...(info || {}),
			messageID: info?.messageID,
			threadID,
			acked: Boolean(info?.messageID)
		};
	}
	finally {
		if (downloaded?.filePath) {
			// The FCA may still be reading the attachment stream after
			// sendMessage resolves, so delete the temp file later.
			const timer = setTimeout(() => {
				try { fs.unlinkSync(downloaded.filePath); } catch (_) {}
			}, 120000);
			if (typeof timer.unref === "function")
				timer.unref();
		}
	}
}

module.exports = {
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
};
