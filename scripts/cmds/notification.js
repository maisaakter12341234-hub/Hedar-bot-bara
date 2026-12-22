const { getStreamsFromAttachment } = global.utils;
const moment = require("moment-timezone");

module.exports = {
	config: {
		name: "notification",
		aliases: ["notify", "noti"],
		version: "2.1",
		author: "Anik Islam Sadik",
		countDown: 5,
		role: 2,
		description: {
			vi: "Gửi thông báo từ admin đến all box",
			en: "Send notification from admin to all box"
		},
		category: "owner",
		guide: {
			en: "{pn} <text> | reply/attach photo"
		},
		envConfig: {
			delayPerGroup: 250
		}
	},

	langs: {
		vi: {
			missingMessage: "⚠ Vui lòng nhập tin nhắn hoặc đính kèm ảnh",
			sendingNotification: "🍭 Đang gửi đến %1 nhóm...",
			sentNotification: "✓ Thành công: %1 nhóm",
			errorSendingNotification: "✗ Thất bại: %1 nhóm%2"
		},
		en: {
			missingMessage: "⚠ Please enter a message or attach a photo",
			sendingNotification: "🍭 Sending to %1 groups...",
			sentNotification: "✓ Success: %1 groups",
			errorSendingNotification: "✗ Failed: %1 groups%2"
		}
	},

	onStart: async function ({ message, api, event, args, commandName, envCommands, threadsData, usersData, getLang }) {
		const { delayPerGroup } = envCommands[commandName];

		const attachments = [
			...(event.attachments || []),
			...(event.messageReply?.attachments || [])
		].filter(item => ["photo", "png", "animated_image", "video", "audio"].includes(item.type));

		if (!args[0] && attachments.length === 0)
			return message.reply(getLang("missingMessage"));

		const adminName = await usersData.getName(event.senderID);
		const time = moment().tz("Asia/Dhaka").format("hh:mm A • DD/MM/YYYY");
		const text = args.join(" ");

		const body =
			"╭─〔 𝓝𝓸𝓽𝓲𝓯𝓲𝓬𝓪𝓽𝓲𝓸𝓷 〕─╮\n" +
			(text ? `│ 🛎️ ${text}\n` : "") +
			`│ 👑 ${adminName}\n` +
			`│ 🕒 ${time}\n` +
			"╰────────────────╯";

		const allThreadID = (await threadsData.getAll()).filter(t => t.isGroup && t.members.find(m => m.userID == api.getCurrentUserID())?.inGroup);
		message.reply(getLang("sendingNotification", allThreadID.length));

		let sendSucces = 0;
		const errors = {};

		for (const thread of allThreadID) {
			const tid = thread.threadID;
			try {
				const form = { body };
				if (attachments.length > 0)
					form.attachment = await getStreamsFromAttachment(attachments);
				await api.sendMessage(form, tid);
				sendSucces++;
			}
			catch (e) {
				const key = e?.errorDescription || e?.message || "Unknown";
				if (!errors[key])
					errors[key] = [];
				errors[key].push(tid);
			}
			await new Promise(resolve => setTimeout(resolve, delayPerGroup));
		}

		let msg = "";
		if (sendSucces > 0)
			msg += getLang("sentNotification", sendSucces) + "\n";
		const failCount = Object.values(errors).reduce((a, b) => a + b.length, 0);
		if (failCount > 0) {
			const detail = Object.entries(errors).reduce((a, [desc, ids]) => a + `\n\n⚠️ ${desc}\n${ids.map(id => ` ➜ ${id}`).join("\n")}`, "");
			msg += getLang("errorSendingNotification", failCount, detail);
		}
		message.reply(msg);
	}
};
