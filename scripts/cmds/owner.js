const fs = require("fs-extra");
const request = require("request");
const path = require("path");

module.exports = {
  config: {
    name: "owner",
    aliases: ["info", "intro"],
    version: "1.4.0",
    author: "Anik Islam Sadik",
    role: 0,
    shortDescription: "Owner information with video",
    category: "Information",
    guide: {
      en: "owner"
    }
  },

  onStart: async function ({ api, event }) {
    const ownerText = 
`╭─ 👑 Oᴡɴᴇʀ Iɴғᴏ 👑 ─╮
│ 👤 Nᴀᴍᴇ       : Aᴋᴀsʜ Aʜᴍᴇᴅ
│ 🦋 Nɪᴄᴋ       : ফু্ঁল্ঁ ও্ঁয়া্ঁলা্ঁ
│ 🎂 Aɢᴇ        : 𝟭𝟵+
│ 💘 Rᴇʟᴀᴛɪᴏɴ : 𝗦𝗶𝗻𝗴𝗹𝗲
│ 🎓 Pʀᴏғᴇssɪᴏɴ : 𝗦𝘁𝘂𝗱𝗲𝗻𝘁
│ 📚 Eᴅᴜᴄᴀᴛɪᴏɴ : 𝗜𝗻𝘁𝗲𝗿 𝟭𝘀𝘁 𝗬𝗲𝗮𝗿
│ 🏡 Lᴏᴄᴀᴛɪᴏɴ : 𝗞𝗵𝘂𝗹𝗻𝗮
├─ 🔗 Cᴏɴᴛᴀᴄᴛ ─╮
│ 📘 Facebook  :  id=AK A SH ||
│ 💬 Messenger: id=AK A SH ||
│ 📞 WhatsApp  : 01614144294
╰────────────────╯`;

    const cacheDir = path.join(__dirname, "cache");
    const videoPath = path.join(cacheDir, "owner.mp4");

    if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir);

    const videoLink = "https://i.imgur.com/Dy3AIw5.mp4";

    const send = () => {
      api.sendMessage(
        {
          body: ownerText,
          attachment: fs.createReadStream(videoPath)
        },
        event.threadID,
        () => {
          if (fs.existsSync(videoPath)) fs.unlinkSync(videoPath);
        },
        event.messageID
      );
    };

    request(encodeURI(videoLink))
      .on("error", () => {
        api.sendMessage(ownerText, event.threadID, event.messageID);
      })
      .pipe(fs.createWriteStream(videoPath))
      .on("close", send);
  }
};
