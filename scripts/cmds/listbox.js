module.exports = {
  config: {
    name: "listbox",
    aliases: ["grouplist", "listgroup"],
    version: "2.8",
    author: "Toshiro Editz",
    countDown: 5,
    role: 2,
    shortDescription: {
      en: "List all groups with controls."
    },
    longDescription: {
      en: "List all group chats with options to leave, join and navigate."
    },
    category: "GROUP",
    guide: {
      en: "{pn} [page]"
    }
  },

  onStart: async function ({
    api,
    event,
    args,
    commandName
  }) {
    try {
      const threads = await api.getThreadList(
        1000,
        null,
        ["INBOX"]
      );

      const groups = threads.filter(
        thread => thread?.isGroup === true
      );

      if (!groups.length) {
        return api.sendMessage(
          "❌ No group chats found.",
          event.threadID,
          event.messageID
        );
      }

      const limit = 10;
      const totalPages = Math.ceil(
        groups.length / limit
      );

      let page = parseInt(args[0]) || 1;

      if (page < 1 || page > totalPages) {
        return api.sendMessage(
          `❌ Invalid page!\nChoose between 1 and ${totalPages}.`,
          event.threadID,
          event.messageID
        );
      }

      const msg = getPageMessage(
        groups,
        page,
        limit,
        totalPages
      );

      return api.sendMessage(
        msg,
        event.threadID,
        (err, info) => {
          if (err) return;

          global.GoatBot.onReply.set(
            info.messageID,
            {
              commandName,
              messageID: info.messageID,
              author: event.senderID,
              allGroups: groups,
              page
            }
          );
        },
        event.messageID
      );

    } catch (error) {
      console.error("[LISTBOX ERROR]", error);

      return api.sendMessage(
        `❌ Failed to fetch groups.\n${error.message}`,
        event.threadID,
        event.messageID
      );
    }
  },

  onReply: async function ({
    api,
    event,
    Reply,
    commandName
  }) {
    try {
      const {
        author,
        allGroups,
        page,
        messageID
      } = Reply;

      if (event.senderID !== author) return;

      const input = String(
        event.body || ""
      ).trim();

      if (!input) return;

      const args = input.split(/\s+/);
      const action = args[0].toLowerCase();

      const limit = 10;
      const totalPages = Math.ceil(
        allGroups.length / limit
      );

      if (
        action === "left" ||
        action === "leave" ||
        action === "out"
      ) {
        const indexes = args
          .slice(1)
          .map(Number)
          .filter(Number.isInteger);

        if (!indexes.length) {
          return api.sendMessage(
            "⚠️ Example: left 1 2 3",
            event.threadID,
            event.messageID
          );
        }

        let count = 0;

        for (const index of indexes) {
          const groupIndex =
            (page - 1) * limit + index - 1;

          if (
            groupIndex < 0 ||
            groupIndex >= allGroups.length
          ) {
            continue;
          }

          try {
            await api.removeUserFromGroup(
              api.getCurrentUserID(),
              allGroups[groupIndex].threadID
            );

            count++;
          } catch (error) {
            console.error(
              `[LISTBOX LEAVE] ${allGroups[groupIndex].threadID}`,
              error
            );
          }
        }

        return api.sendMessage(
          `✅ Left ${count} group(s).`,
          event.threadID,
          event.messageID
        );
      }

      if (action === "join") {
        const index = parseInt(args[1]);

        if (isNaN(index)) {
          return api.sendMessage(
            "⚠️ Example: join 1",
            event.threadID,
            event.messageID
          );
        }

        const groupIndex =
          (page - 1) * limit + index - 1;

        if (
          groupIndex < 0 ||
          groupIndex >= allGroups.length
        ) {
          return api.sendMessage(
            "❌ Invalid group number.",
            event.threadID,
            event.messageID
          );
        }

        const group = allGroups[groupIndex];

        const name =
          group.threadName ||
          group.name ||
          "Unknown Group";

        try {
          await api.addUserToGroup(
            event.senderID,
            group.threadID
          );

          return api.sendMessage(
            `✅ Added to "${name}".`,
            event.threadID,
            event.messageID
          );
        } catch (error) {
          console.error("[LISTBOX JOIN]", error);

          return api.sendMessage(
            `❌ Failed to add you to "${name}".`,
            event.threadID,
            event.messageID
          );
        }
      }

      let newPage = page;

      if (action === "next") {
        newPage++;
      } else if (
        action === "back" ||
        action === "prev"
      ) {
        newPage--;
      } else if (/^\d+$/.test(action)) {
        newPage = parseInt(action);
      } else {
        return;
      }

      if (
        newPage < 1 ||
        newPage > totalPages
      ) {
        return api.sendMessage(
          `❌ Choose a page between 1 and ${totalPages}.`,
          event.threadID,
          event.messageID
        );
      }

      const msg = getPageMessage(
        allGroups,
        newPage,
        limit,
        totalPages
      );

      try {
        await api.unsendMessage(messageID);
      } catch {}

      return api.sendMessage(
        msg,
        event.threadID,
        (err, info) => {
          if (err) return;

          global.GoatBot.onReply.set(
            info.messageID,
            {
              commandName,
              messageID: info.messageID,
              author: event.senderID,
              allGroups,
              page: newPage
            }
          );
        },
        event.messageID
      );

    } catch (error) {
      console.error(
        "[LISTBOX REPLY ERROR]",
        error
      );

      return api.sendMessage(
        `❌ Error: ${error.message}`,
        event.threadID,
        event.messageID
      );
    }
  }
};

function getPageMessage(
  groups,
  page,
  limit,
  totalPages
) {
  const start = (page - 1) * limit;

  const currentGroups = groups.slice(
    start,
    start + limit
  );

  let msg =
    `╭━━━〔 GROUP LIST 〕━━━╮\n` +
    `┃ 📊 Total: ${groups.length}\n` +
    `┃ 📄 Page: ${page}/${totalPages}\n` +
    `╰━━━━━━━━━━━━━━━━━━━━╯\n\n`;

  currentGroups.forEach((group, index) => {
    const number = start + index + 1;

    const name =
      group.threadName ||
      group.name ||
      "Unnamed Group";

    msg +=
      `╭─〔 ${number} 〕\n` +
      `├‣ 👥 ${name}\n` +
      `├‣ 🆔 ${group.threadID}\n` +
      `╰──────────────╯\n\n`;
  });

  msg +=
    `╭━━━〔 CONTROLS 〕━━━╮\n` +
    `┃ next → Next page\n` +
    `┃ back → Previous page\n` +
    `┃ <number> → Go to page\n` +
    `┃ left 1 → Leave group\n` +
    `┃ join 1 → Join group\n` +
    `╰━━━━━━━━━━━━━━━━━━━━╯`;

  return msg;
}
