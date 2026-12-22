const axios = require("axios");
const fs = require("fs-extra");
const path = require("path");

module.exports = {
	config: {
		name: "pfp",
		aliases: ["avatar", "profilepic", "pp"],
		version: "2.3.0",
		author: "Toshiro Editz",
		countDown: 5,
		role: 0,

		shortDescription: {
			en: "Get HD profile picture and cover photo"
		},

		longDescription: {
			en: "Fetch user's HD profile picture and cover photo."
		},

		category: "image",

		guide: {
			en:
				"{pn}\n" +
				"{pn} @mention\n" +
				"{pn} <uid>\n" +
				"{pn} <facebook link>"
		}
	},

	onStart: async function ({ api, event, args }) {
		const cacheDir = path.join(__dirname, "cache");

		await fs.ensureDir(cacheDir);

		const files = [];

		try {
			let uid = event.senderID;

			if (event.messageReply) {
				uid = event.messageReply.senderID;
			}

			else if (
				event.mentions &&
				Object.keys(event.mentions).length > 0
			) {
				uid = Object.keys(event.mentions)[0];
			}

			else if (args[0]) {
				if (!isNaN(args[0])) {
					uid = args[0];
				}

				else if (args[0].includes("facebook.com/")) {
					const idMatch = args[0].match(
						/profile\.php\?id=(\d+)/
					);

					if (idMatch) {
						uid = idMatch[1];
					}

					else {
						const numericMatch =
							args[0].match(
								/facebook\.com\/(\d+)/
							);

						if (numericMatch) {
							uid = numericMatch[1];
						}

						else {
							const vanityMatch =
								args[0].match(
									/facebook\.com\/([^/?]+)/
								);

							if (vanityMatch) {
								try {
									const response =
										await axios.get(
											`https://www.facebook.com/${vanityMatch[1]}`,
											{
												timeout: 15000,
												headers: {
													"User-Agent":
														"Mozilla/5.0"
												}
											}
										);

									const uidMatch =
										response.data.match(
											/"userID":"(\d+)"/
										);

									if (uidMatch) {
										uid = uidMatch[1];
									}
								}

								catch (error) {
									return api.sendMessage(
										"❌ Could not extract UID from Facebook link.",
										event.threadID,
										event.messageID
									);
								}
							}
						}
					}
				}
			}

			if (!uid || isNaN(uid)) {
				return api.sendMessage(
					"❌ Invalid UID.",
					event.threadID,
					event.messageID
				);
			}

			const userInfo =
				await api.getUserInfoV2(uid);

			const user =
				userInfo?.[uid] ||
				userInfo?.data?.[uid] ||
				userInfo?.data;

			if (!user) {
				return api.sendMessage(
					"❌ User information not found.",
					event.threadID,
					event.messageID
				);
			}

			const name =
				user.name ||
				`${user.firstName || ""} ${user.lastName || ""}`.trim() ||
				"Unknown User";

			const avatarURL =
				`https://graph.facebook.com/${uid}/picture?width=720&height=720&access_token=6628568379%7Cc1e620fa708a1d5696fb991c1bde5662`;

			const coverURL =
				user.coverPhoto;

			const attachments = [];

			if (avatarURL) {
				const pfpPath = path.join(
					cacheDir,
					`pfp_${uid}_${Date.now()}.jpg`
				);

				try {
					const response =
						await axios.get(
							avatarURL,
							{
								responseType:
									"arraybuffer",

								timeout: 20000,

								maxRedirects: 5,

								headers: {
									"User-Agent":
										"Mozilla/5.0"
								}
							}
						);

					await fs.writeFile(
						pfpPath,
						Buffer.from(
							response.data
						)
					);

					attachments.push(
						fs.createReadStream(
							pfpPath
						)
					);

					files.push(
						pfpPath
					);
				}

				catch (error) {
					console.log(
						"PFP download error:",
						error.message
					);
				}
			}

			if (coverURL) {
				const coverPath =
					path.join(
						cacheDir,
						`cover_${uid}_${Date.now()}.jpg`
					);

				try {
					const response =
						await axios.get(
							coverURL,
							{
								responseType:
									"arraybuffer",

								timeout: 20000,

								maxRedirects: 5,

								headers: {
									"User-Agent":
										"Mozilla/5.0"
								}
							}
						);

					await fs.writeFile(
						coverPath,
						Buffer.from(
							response.data
						)
					);

					attachments.push(
						fs.createReadStream(
							coverPath
						)
					);

					files.push(
						coverPath
					);
				}

				catch (error) {
					console.log(
						"Cover download error:",
						error.message
					);
				}
			}

			if (!attachments.length) {
				return api.sendMessage(
					"❌ Could not download profile images.",
					event.threadID,
					event.messageID
				);
			}

			const status =
				avatarURL && coverURL
					? "🖼️ PFP + Cover"
					: avatarURL
						? "🖼️ PFP"
						: "🖼️ Cover";

			const body =
				`╭───〔 𝑷𝑹𝑶𝑭𝑰𝑳𝑬 〕───╮\n` +
				`│ 👤 Name: ${name}\n` +
				`│ 🆔 UID: ${uid}\n` +
				`│ ${status}\n` +
				`╰──────────────────╯`;

			return api.sendMessage(
				{
					body,
					attachment: attachments
				},
				event.threadID,
				async () => {
					setTimeout(
						async () => {
							for (
								const file of files
							) {
								try {
									if (
										await fs.pathExists(
											file
										)
									) {
										await fs.remove(
											file
										);
									}
								}

								catch {}
							}
						},
						10000
					);
				},
				event.messageID
			);
		}

		catch (error) {
			console.error(
				"[PFP ERROR]",
				error
			);

			for (
				const file of files
			) {
				try {
					if (
						await fs.pathExists(
							file
						)
					) {
						await fs.remove(
							file
						);
					}
				}

				catch {}
			}

			return api.sendMessage(
				`❌ Error: ${error.message}`,
				event.threadID,
				event.messageID
			);
		}
	}
};
