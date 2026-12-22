const pidusage = require("pidusage");
const si = require("systeminformation");

const AVATAR_EFFECTS = ["avatar_love", "avatar_angry", "avatar_laugh", "avatar_cry"];
const randomEffect = () => AVATAR_EFFECTS[Math.floor(Math.random() * AVATAR_EFFECTS.length)];

// CPU info বদলায় না, তাই একবারই নেওয়া হবে
let cpuInfoPromise = null;
const getCpuInfo = () => {
  if (!cpuInfoPromise)
    cpuInfoPromise = si.cpu().catch(() => ({ cores: "?", processors: "?" }));
  return cpuInfoPromise;
};

// Group count ৫ মিনিট cache থাকবে, panel-কে অপেক্ষা করতে হবে না
let gcCache = { count: null, at: 0 };
const getGcCount = api => {
  const fresh = Date.now() - gcCache.at < 5 * 60 * 1000;
  if (gcCache.count !== null && fresh)
    return Promise.resolve(gcCache.count);

  const fetchCount = api.getThreadList(100, null, ["INBOX"])
    .then(threads => {
      gcCache = { count: threads.filter(t => t.isGroup).length, at: Date.now() };
      return gcCache.count;
    })
    .catch(() => gcCache.count ?? 0);

  // পুরোনো cache থাকলে সেটাই দিয়ে দাও, নতুনটা background-এ আসুক
  return gcCache.count !== null ? Promise.resolve(gcCache.count) : fetchCount;
};


module.exports = {
  config: {
    name: "up",
    aliases: ["up"],
    version: "1.5",
    author: "Anik Islam Sadik",
    countDown: 2,
    role: 0,
    shortDescription: "system uptime",
    longDescription: "Fast boot → dashboard with CPU, owner, and GC count",
    category: "system"
  },

  onStart: async function ({ api, event }) {
    // সব জায়গায় এই একটা নামই ব্যবহার হবে
    const botName = "Ꭷвιтσ Ᏼσт ѕүѕтєм";

    // Loading ছাড়া সরাসরি panel যাবে, একটা random avatar effect-সহ
    const effect = randomEffect();

    const buildPanel = async () => {
      const uptime = process.uptime();
      const d = Math.floor(uptime / 86400);
      const h = Math.floor((uptime % 86400) / 3600);
      const m = Math.floor((uptime % 3600) / 60);
      const s = Math.floor(uptime % 60);

      const [gcCount, mem, load, cpu] = await Promise.all([
        getGcCount(api),
        si.mem(),
        pidusage(process.pid),
        getCpuInfo()
      ]);

      const now = new Date();
      const date = now.toLocaleDateString("en-US");
      const time = now.toLocaleTimeString("en-US", { hour12: false });

      return `╔═════════════════════╗
║ 🎀 ${botName} 🎀
╠═════════════════════╣
║ ❤️‍🩹 Uptime   : ${d}d ${h}h ${m}m ${s}s
║ 🎀 Date     : ${date}
║ 🐰 Time     : ${time}
║
║ ❤️‍🩹 CPU Load : ${load.cpu.toFixed(1)}%
║ 🎀 CPU Cores: ${cpu.cores}
║ 🐰 Threads  : ${cpu.processors}
║ ❤️‍🩹 RAM Used : ${(mem.used / 1024 ** 3).toFixed(2)} GB
║ 🎀 RAM Total: ${(mem.total / 1024 ** 3).toFixed(2)} GB
║ 🐰 Group Chats : ${gcCount}
║
║ ❤️‍🩹 PID      : ${process.pid}
║ 🎀 Node.js  : ${process.version}
║ 🐰 Owner   : A     K      A      S       H      ✿
╠═════════════════════╣
║    💠 SYSTEM RUNNING 💠
╚═════════════════════╝`;
    };

    // Loading-ও নেই, auto-update edit-ও নেই — menu একবারই সরাসরি যাবে
    const panel = await buildPanel();
    await api.sendMessage(
      { body: panel, textEffect: effect },
      event.threadID,
      null,
      event.messageID
    );
  }
};
