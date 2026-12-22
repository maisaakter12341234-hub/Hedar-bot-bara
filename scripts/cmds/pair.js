const axios = require("axios");
const fs = require("fs");
const path = require("path");

async function getApiBase() {
  try {
    const GITHUB_RAW = "https://raw.githubusercontent.com/Saim-x69x/sakura/main/ApiUrl.json";
    const res = await axios.get(GITHUB_RAW);
    return res.data.saimx69x;
  } catch (e) {
    console.error("GitHub raw fetch error:", e.message);
    return null;
  }
}

async function toFont(text, id = 21) {
  try {
    const apiBase = await getApiBase();
    if (!apiBase) return text;
    const apiUrl = `${apiBase}/api/font?id=${id}&text=${encodeURIComponent(text)}`;
    const { data } = await axios.get(apiUrl);
    return data.output || text;
  } catch (e) {
    console.error("Font API error:", e.message);
    return text;
  }
}

module.exports = {
  config: {
    name: "pair",
    aliases: ["pr", "lovepair", "match"],
    author: "Saimx69x | Anik Islam Sadik",
    version: "2.1",
    role: 0,
    category: "love",
    shortDescription: { en: "💘 Generate a love match between you and another group member" },
    longDescription: { en: "This command calculates a love match based on gender, tag, or reply. Shows avatars, background, and love percentage." },
    guide: { en: "{p}{n} — Random match\n{p}{n} @tag — Match with tagged user\nReply to a message with {p}{n} — Match with replied user" }
  },

  onStart: async function ({ api, event, usersData }) {
    try {
      const senderData = await usersData.get(event.senderID);
      let senderName = senderData.name;

      let matchID = null;
      let matchName = "";

      // 1. Check if the user replied to someone's message
      if (event.type === "message_reply") {
        matchID = event.messageReply.senderID;
      } 
      // 2. Check if the user tagged/mentioned someone
      else if (Object.keys(event.mentions || {}).length > 0) {
        matchID = Object.keys(event.mentions)[0];
      }

      // If a specific target is selected via reply or tag
      if (matchID) {
        if (matchID === event.senderID) {
          return api.sendMessage("❌ You can't pair with yourself!", event.threadID, event.messageID);
        }
        const targetData = await usersData.get(matchID);
        matchName = targetData.name;
      } 
      // 3. Fallback to random matchmaking if no tag or reply
      else {
        const threadData = await api.getThreadInfo(event.threadID);
        const users = threadData.userInfo;

        const myData = users.find(user => user.id === event.senderID);
        if (!myData || !myData.gender) return api.sendMessage("⚠️ Could not determine your gender. Please try again later.", event.threadID, event.messageID);

        const myGender = myData.gender.toUpperCase();
        let matchCandidates = [];

        if (myGender === "MALE") matchCandidates = users.filter(user => user.gender === "FEMALE" && user.id !== event.senderID);
        else if (myGender === "FEMALE") matchCandidates = users.filter(user => user.gender === "MALE" && user.id !== event.senderID);
        else return api.sendMessage("⚠️ Your gender is undefined. Cannot find a match. Please try again later.", event.threadID, event.messageID);

        if (matchCandidates.length === 0) return api.sendMessage("❌ No suitable match found in the group. Please try again later.", event.threadID, event.messageID);

        const selectedMatch = matchCandidates[Math.floor(Math.random() * matchCandidates.length)];
        matchID = selectedMatch.id;
        matchName = selectedMatch.name;
      }

      // Format names
      senderName = await toFont(senderName, 21);
      matchName = await toFont(matchName, 21);

      // Generate Avatar URLs
      const avatar1 = `https://graph.facebook.com/${event.senderID}/picture?width=720&height=720&access_token=6628568379%7Cc1e620fa708a1d5696fb991c1bde5662`;
      const avatar2 = `https://graph.facebook.com/${matchID}/picture?width=720&height=720&access_token=6628568379%7Cc1e620fa708a1d5696fb991c1bde5662`;

      const apiBase = await getApiBase();
      if (!apiBase) return api.sendMessage("❌ Failed to fetch API base. Please try again later.", event.threadID, event.messageID);

      const apiUrl = `${apiBase}/api/pair?avatar1=${encodeURIComponent(avatar1)}&avatar2=${encodeURIComponent(avatar2)}`;
      const outputPath = path.join(__dirname, "pair_output.png");

      const imageRes = await axios.get(apiUrl, { responseType: "arraybuffer" });
      fs.writeFileSync(outputPath, Buffer.from(imageRes.data, "binary"));

      const lovePercent = Math.floor(Math.random() * 31) + 70; // 70 to 100%

      const message = `💞 𝗠𝗮𝘁𝗰𝗵𝗺𝗮𝗸𝗶𝗻𝗴 𝗖𝗼𝗺𝗽𝗹𝗲𝘁𝗲 💞

🎀 ${senderName} ✨️
🎀 ${matchName} ✨️

🕊️ 𝓓𝓮𝓼𝓽𝓲𝓷𝔂 𝓱𝓪𝓼 𝔀𝓻𝓲𝓽𝓽𝓮𝓷 𝔂𝓸𝓾𝓻 𝓷𝓪𝓶𝓮𝓼 𝓽𝓸𝓰𝓮𝓽𝓱𝓮𝓻 🌹 
𝓜𝓪𝔂 𝔂𝓸𝓾𝓻 𝓫𝓸𝓷𝓭 𝓵𝓪𝓼𝓽 𝓯𝓸𝓻𝓮𝓿𝓮𝓻 ✨️ 

💘 𝙲𝚘𝚖𝚙𝚊𝚝𝚒𝚋𝚒𝚕𝚒𝚝𝚢: ${lovePercent}% 💘`;

      api.sendMessage(
        { body: message, attachment: fs.createReadStream(outputPath) },
        event.threadID,
        () => fs.unlinkSync(outputPath),
        event.messageID
      );

    } catch (error) {
      console.error(error);
      api.sendMessage("❌ An error occurred while trying to find a match. Please try again later.", event.threadID, event.messageID);
    }
  }
};
