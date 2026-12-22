const FORK_TEXT = "-একটা segsy gf দিলে Fork দিবো! তর বউয়ের ওই জায়গায় Ummah__!🥵💋💦🫦👅👀";
const replied = new Set();

module.exports = {
  config: {
    name: "fork",
    version: "1.1",
    author: "Akash Ahmed",
    countDown: 5,
    role: 0,
    shortDescription: "Fork reply",
    category: "utility",
    guide: {
      en: "{p}fork"
    }
  },

  onStart: async function ({ message }) {
    return message.reply(FORK_TEXT);
  },

  onChat: async function ({ message, event }) {
    if (!event.body || event.body.toLowerCase().trim() !== "fork") return;

    if (replied.has(event.messageID)) return;
    replied.add(event.messageID);
    setTimeout(() => replied.delete(event.messageID), 60000);

    return message.reply(FORK_TEXT);
  }
};
