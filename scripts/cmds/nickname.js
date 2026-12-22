module.exports = {
  config: {
    name: "nickname",
    aliases: ["nick", "setnick"],
    version: "1.0.0",
    author: "Toshiro Editz",
    countDown: 3,
    role: 1,
    shortDescription: "Change a member's nickname",
    category: "box chat",
    guide: "{pn} [name] or reply to a user's message"
  },

  onStart: async function ({ api, event, args }) {
    const name = args.join(" ").trim();

    if (!name)
      return api.sendMessage("❌ Please provide a nickname.", event.threadID);

    const targetID = event.type === "message_reply"
      ? event.messageReply.senderID
      : event.senderID;

    try {
      await api.changeNickname(name, event.threadID, targetID);
      return api.sendMessage(
        `✅ Nickname changed to: ${name}`,
        event.threadID
      );
    } catch (err) {
      return api.sendMessage(
        `❌ Failed to change nickname: ${err.message}`,
        event.threadID
      );
    }
  }
};