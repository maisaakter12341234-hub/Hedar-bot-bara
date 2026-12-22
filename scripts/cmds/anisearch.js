const axios = require("axios");

const API = "https://toshiro-cmd.vercel.app/api/search/ani";

module.exports = {
  config: {
    name: "anisearch",
    aliases: ["ani", "anime"],
    version: "1.0.0",
    author: "Toshiro Editz",
    countDown: 10,
    role: 0,
    shortDescription: "Search anime videos",
    longDescription: "Search anime videos by keyword",
    category: "media",
    guide: "{pn} <keyword>"
  },

  onStart: async function ({ api, event, args }) {
    const { threadID, messageID } = event;
    const keyword = args.join(" ").trim();

    if (!keyword) {
      api.setMessageReaction("❌", messageID, () => {});
      return;
    }

    try {
      api.setMessageReaction("🌸", messageID, () => {});

      const response = await axios.get(API, {
        params: { keyword },
        timeout: 45000
      });

      const data = response.data;

      if (!data.success || !data.result || !data.result.video) {
        api.setMessageReaction("❌", messageID, () => {});
        return;
      }

      const result = data.result;

      const title = result.title || "Anime Video";
      const author = result.author || "Unknown";
      const duration = result.duration || "Unknown";

      const videoResponse = await axios.get(result.video, {
        responseType: "stream",
        timeout: 45000
      });

      const message = {
        body:
          `╭──────────╮\n` +
          `│  ❄️ ${title}\n` +
          `│  ❄️ ${author}\n` +
          `│  ❄️ Duration: ${duration}s\n` +
          `╰──────────╯`,
        attachment: videoResponse.data
      };

      return api.sendMessage(message, threadID);

    } catch (error) {
      console.error("AniSearch Error:", error.message);
      api.setMessageReaction("❌", messageID, () => {});
    }
  }
};
