// effect — Messenger effect tester (from tryeff.js, adapted for GoatBot).
// Sends only the effect message itself. If MQTT is not connected, nothing
// is sent (no HTTP fallback).

const TEXT_EFFECTS = {
	hearts: "1",
	heart: "1",
	love: "1",
	gift: "2",
	present: "2",
	box: "2",
	giftbox: "2",
	confetti: "3",
	party: "3",
	celebrate: "3",
	celebration: "3",
	fire: "4",
	flame: "4",
	hot: "4",
	halloween: "5",
	nomnom: "6",
	nom_nom: "6",
	nom_nom_dash: "6",
	newyear: "7",
	newyears: "7",
	new_years: "7",
	valentine: "8",
	valentines: "8",
	valentines_day: "8",
	antivalentines: "9",
	anti_valentines: "9"
};

const AVATAR_EFFECTS = {
	avatar_love: "1000",
	avatar_angry: "1001",
	avatar_anger: "1001",
	avatar_laugh: "1002",
	avatar_cry: "1003"
};

const ALIAS_CASES = [
	{ alias: "textEffect", effect: "hearts" },
	{ alias: "power_up_style", effect: "fire" },
	{ alias: "textEffect", effect: 1003 }
];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function mqttReady(api, ctx) {
	return Boolean((ctx && ctx.mqttClient) || (api && api.mqttClient) || global.mqttClient);
}

module.exports = {
	config: {
		name: "effect",
		aliases: ["effects", "effact", "tryeff"],
		version: "2.0.0",
		author: "αкαѕн",
		countDown: 3,
		role: 0,
		shortDescription: "Messenger effect test",
		longDescription: "Test Messenger text and avatar effects. No argument = random avatar effect.",
		category: "fun",
		guide: {
			en: "{pn} [all|avatars|aliases|list|<effect> <message>]"
		}
	},

	onStart: async function ({ api, event, args }) {
		const { threadID, messageID } = event;
		const sub = (args[0] || "").toLowerCase();
		const ctx = api.ctx || global.ctx || {};
		const live = mqttReady(api, ctx);

		// No argument: random avatar effect
		if (!sub) {
			const list = Object.keys(AVATAR_EFFECTS).filter(k => k !== "avatar_anger");
			const effect = list[Math.floor(Math.random() * list.length)];
			return api.sendMessage({ body: effect, textEffect: effect }, threadID);
		}

		// list: names only
		if (sub === "list" || sub === "ids") {
			const textRows = Object.keys(TEXT_EFFECTS).map(n => `• ${n}`).join("\n");
			const avatarRows = Object.keys(AVATAR_EFFECTS).map(n => `• ${n}`).join("\n");
			return api.sendMessage(
				"✨ Text effects\n\n" + textRows +
				"\n\n🧑 Avatar effects\n\n" + avatarRows +
				"\n\nUsage:\n" +
				"• effect all\n" +
				"• effect avatars\n" +
				"• effect aliases\n" +
				"• effect <effect> [message]",
				threadID,
				null,
				messageID
			);
		}

		// No MQTT -> do not send (avoids HTTP fallback)
		if (!live)
			return api.sendMessage("❌ MQTT connected na.", threadID, null, messageID);

		// Single effect: only the styled message
		if (sub !== "all" && sub !== "aliases" && sub !== "avatars") {
			const name = AVATAR_EFFECTS["avatar_" + sub] ? "avatar_" + sub : sub;
			if (!TEXT_EFFECTS[name] && !AVATAR_EFFECTS[name])
				return api.sendMessage(`❌ Unknown effect "${sub}".`, threadID, null, messageID);

			const body = args.slice(1).join(" ") || name;
			try {
				return await api.sendMessage({ body, textEffect: name }, threadID);
			} catch (err) {
				return api.sendMessage(`❌ ${err.message || err}`, threadID, null, messageID);
			}
		}

		// all / avatars / aliases: only the effect messages
		let cases;
		if (sub === "avatars") {
			cases = ["avatar_love", "avatar_angry", "avatar_laugh", "avatar_cry"]
				.map(e => ({ alias: "textEffect", effect: e, body: e }));
		} else if (sub === "all") {
			cases = ["hearts", "gift", "confetti", "fire", "halloween",
				"avatar_love", "avatar_angry", "avatar_laugh", "avatar_cry"]
				.map(e => ({ alias: "textEffect", effect: e, body: e }));
		} else {
			cases = ALIAS_CASES.map(c => ({ ...c, body: c.alias }));
		}

		for (const c of cases) {
			const msg = { body: c.body };
			msg[c.alias] = c.effect;
			try {
				await api.sendMessage(msg, threadID);
			} catch (err) {
				await api.sendMessage(`❌ ${c.effect}: ${err.message || err}`, threadID);
			}
			await sleep(800);
		}
	}
};
