const axios = require("axios");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Local AutoDL — downloads up to 100 MB, sends with the Auto Download box
// and the 🎀powered by akash 🎀 footer. Replaces the old remote hub loader,
// whose upload step hung silently with no error and no timeout.

const MAX_BYTES = 100 * 1024 * 1024;
const FOOTER = "🎀powered by akash 🎀";
const UA =
  "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 " +
  "Chrome/120 Mobile Safari/537.36";

const PLATFORMS = [
  { name: "TikTok", styled: "𝙏𝙞𝙠𝙏𝙤𝙠", test: /(?:tiktok\.com|vt\.tiktok|vm\.tiktok)/i },
  { name: "Facebook", styled: "𝙁𝙖𝙘𝙚𝙗𝙤𝙤𝙠", test: /(?:facebook\.com|fb\.watch|fb\.com)/i },
  { name: "Instagram", styled: "𝙄𝙣𝙨𝙩𝙖𝙜𝙧𝙖𝙢", test: /instagram\.com/i },
  { name: "YouTube", styled: "𝙔𝙤𝙪𝙏𝙪𝙗𝙚", test: /(?:youtube\.com|youtu\.be)/i },
  { name: "Twitter", styled: "𝙏𝙬𝙞𝙩𝙩𝙚𝙧", test: /(?:twitter\.com|x\.com)/i },
  { name: "CapCut", styled: "𝘾𝙖𝙥𝘾𝙪𝙩", test: /capcut\.com/i }
];

const detectPlatform = url =>
  PLATFORMS.find(p => p.test.test(url)) || null;

const siputzx = endpoint => ({
  name: `siputzx:${endpoint}`,
  run: async url => {
    const { data } = await axios.get(
      `https://api.siputzx.my.id/api/d/${endpoint}`,
      { params: { url }, timeout: 20000, headers: { "User-Agent": UA } }
    );
    return data;
  }
});


const saveReelsFast = {
  name: "savereelsfast",
  run: async url => {
    const { data } = await axios.get(
      "https://www.savereelsfast.com/api/public/extract",
      { params: { url }, timeout: 20000, headers: { "User-Agent": UA } }
    );
    return data;
  }
};

const tikwm = {
  name: "tikwm",
  run: async url => {
    const { data } = await axios.post(
      "https://www.tikwm.com/api/",
      new URLSearchParams({ url, hd: "1" }).toString(),
      {
        timeout: 30000,
        headers: {
          "User-Agent": UA,
          "Content-Type": "application/x-www-form-urlencoded"
        }
      }
    );
    if (!data || data.code !== 0 || !data.data)
      throw new Error(data?.msg || "tikwm failed");
    const d = data.data;
    return {
      title: d.title,
      author: d.author?.nickname || d.author?.unique_id,
      video: d.hdplay || d.play,
      cover: d.cover
    };
  }
};


const shadowxYt = {
  name: "shadowx:yt",
  run: async url => {
    const { data: list } = await axios.get(
      "https://raw.githubusercontent.com/eshitax/shadowx-apis/refs/heads/main/apis.json",
      { timeout: 10000 }
    );
    const bases = (Array.isArray(list) ? list : [])
      .filter(u => typeof u === "string")
      .map(u => u.replace(/\/+$/, ""));
    let lastError = null;
    for (const base of bases) {
      try {
        const { data } = await axios.get(`${base}/api/yt`, {
          params: { url, type: "mp4", quality: 720 },
          timeout: 60000,
          headers: { "User-Agent": UA }
        });
        if (data?.success && data?.download?.downloadUrl) return data;
        lastError = new Error("shadowx: no download URL");
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("shadowx: no API mirrors");
  }
};


const eryxenx = {
  name: "eryxenx",
  run: async url => {
    const { data } = await axios.get("https://eryxenx.agi.bd/api/video", {
      params: { url }, timeout: 35000, headers: { "User-Agent": UA }
    });
    if (!data?.success || !data?.downloadUrl)
      throw new Error(data?.error || "eryxenx failed");
    return data;
  }
};


const prexzy = endpoint => ({
  name: `prexzy:${endpoint}`,
  run: async url => {
    const { data } = await axios.get(
      `https://prexzyapis.com/download/${endpoint}`,
      { params: { url }, timeout: 35000, headers: { "User-Agent": UA } }
    );
    if (data && data.status === false)
      throw new Error(data.error || data.message || `prexzy:${endpoint} failed`);
    return data;
  }
});


// Cobalt community instances — race several at once, first success wins.
// Official cobalt.tools dropped YouTube, community instances still serve it.
const COBALT_INSTANCES = [
  "https://lime.clxxped.lol",
  "https://cobaltapi.squair.xyz",
  "https://nuko-c.meowing.de",
  "https://api.cobalt.liubquanti.click",
  "https://cobaltapi.kittycat.boo",
  "https://fox.kittycat.boo",
  "https://dog.kittycat.boo",
  "https://melon.clxxped.lol",
  "https://grapefruit.clxxped.lol",
  "https://api.dl.woof.monster",
  "https://api.qwkuns.me",
  "https://cobaltapi.cjs.nz",
  "https://subito-c.meowing.de",
  "https://cobalt.alpha.wolfy.love",
  "https://api.cobalt.blackcat.sweeux.org",
  "https://cobalt.omega.wolfy.love"
];

const cobalt = {
  name: "cobalt",
  run: async url => {
    const attempt = async base => {
      const { data } = await axios.post(
        base + "/",
        { url, videoQuality: "720", downloadMode: "auto", filenameStyle: "basic" },
        {
          timeout: 25000,
          headers: {
            "User-Agent": UA,
            Accept: "application/json",
            "Content-Type": "application/json"
          }
        }
      );
      if (data && (data.status === "tunnel" || data.status === "redirect") && data.url)
        return { title: (data.filename || "").replace(/\.[a-z0-9]+$/i, ""), video: data.url };
      throw new Error(`cobalt ${base}: ${data?.status || "no url"}`);
    };
    // Race in two waves so one slow instance cannot block the rest.
    let lastError = null;
    for (let i = 0; i < COBALT_INSTANCES.length; i += 8) {
      try {
        return await Promise.any(COBALT_INSTANCES.slice(i, i + 8).map(attempt));
      } catch (error) {
        lastError = error?.errors?.[0] || error;
      }
    }
    throw lastError || new Error("cobalt: all instances failed");
  }
};

const PROVIDERS = {
  TikTok: [tikwm, saveReelsFast, prexzy("tiktokv2"), prexzy("tiktok"),
    prexzy("tiktokv3"), prexzy("tiktokv4"), prexzy("tiktokv5"),
    prexzy("tiktokv6"), prexzy("tiktokv7"), prexzy("tiktokv8"),
    prexzy("tiktokv9"), prexzy("aiov7"), eryxenx],
  Facebook: [siputzx("facebook"), prexzy("facebook"), prexzy("facebookv2"),
    saveReelsFast, prexzy("aiov3"), prexzy("aiov4"), eryxenx],
  Instagram: [prexzy("igv2"), siputzx("sssinstagram"), siputzx("fastdl"),
    prexzy("aiov3"), prexzy("aiov4"), eryxenx],
  YouTube: [cobalt, prexzy("ytdlv8"), prexzy("ytdlv6"), prexzy("ytdlv9"),
    prexzy("ytmp4"), prexzy("ytdlv3"), prexzy("ytdlv1"), prexzy("ytdlv4"),
    prexzy("ytdlv2"), prexzy("aiov5"), prexzy("aiov6"), shadowxYt, eryxenx],
  Twitter: [saveReelsFast, prexzy("twitterv5"), prexzy("twitterv4"),
    prexzy("twitterv3"), prexzy("twitterv2"), prexzy("twitter"),
    siputzx("twitter")],
  CapCut: [prexzy("capcut"), siputzx("capcut")]
};

// Shorts/share links confuse some APIs; give them the clean watch URL.
function normalizeUrl(url) {
  try {
    const u = new URL(url);
    const shorts = u.pathname.match(/\/shorts\/([\w-]{6,})/);
    if (shorts) return `https://www.youtube.com/watch?v=${shorts[1]}`;
    if (/youtu\.be$/i.test(u.hostname))
      return `https://www.youtube.com/watch?v=${u.pathname.slice(1)}`;
    u.searchParams.delete("si");
    u.searchParams.delete("feature");
    return u.toString();
  } catch {
    return url;
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Pull title/author/video URL out of whatever shape a provider returns.
function extractMedia(json) {
  const videoKeys = ["video_url", "hdplay", "play", "video", "download", "downloadUrl",
    "download_url", "no_watermark_link", "aweme_link", "url", "link", "media", "file", "src", "hd", "sd"];
  const skipKeys = /cover|thumb|avatar|music|audio|image|photo|profile/i;
  let title = null;
  let author = null;
  const candidates = [];

  const walk = (node, keyHint) => {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      const k = key.toLowerCase();
      if (typeof value === "string") {
        if (!title && ["title", "caption", "desc", "description"].includes(k) && value.trim())
          title = value.trim();
        if (!author && ["author", "nickname", "username", "uploader", "channel", "owner"].includes(k) && value.trim() && !value.startsWith("http"))
          author = value.trim();
        if (/^https?:\/\//i.test(value) && !skipKeys.test(k)) {
          const rank = videoKeys.indexOf(k);
          if (rank !== -1 || /\.(mp4|mov|webm)(\?|$)/i.test(value))
            candidates.push({ url: value, rank: rank === -1 ? 99 : rank });
        }
      } else if (value && typeof value === "object") {
        if (!author && ["author", "user", "owner", "channel"].includes(k)) {
          author = value.nickname || value.name || value.username ||
            value.unique_id || author;
        }
        walk(value, k);
      }
    }
  };

  walk(json, "");
  candidates.sort((a, b) => a.rank - b.rank);
  return { title, author, videoUrl: candidates[0]?.url || null };
}

// Run providers in parallel and yield results in completion order, so the
// fastest API wins instead of waiting for slow/dead ones in sequence.
async function* mediaCandidates(url, platform) {
  const providers = PROVIDERS[platform.name] || [];
  const seen = new Set();
  const queue = [];
  let notify = null;
  let pending = providers.length;
  let lastError = null;

  const wake = () => { if (notify) { const n = notify; notify = null; n(); } };

  for (const provider of providers) {
    (async () => {
      try {
        const json = await provider.run(url);
        if (/outdated|update on google play/i.test(JSON.stringify(json).slice(0, 2000)))
          throw new Error(`${provider.name}: placeholder response`);
        const media = extractMedia(json);
        if (!media.videoUrl)
          throw new Error(`${provider.name}: no video URL in response`);
        if (!seen.has(media.videoUrl)) {
          seen.add(media.videoUrl);
          queue.push({ ...media, provider: provider.name });
        }
      } catch (error) {
        lastError = error;
        console.log(`[AutoDL] ${provider.name} failed: ${error?.message || error}`);
      } finally {
        pending--;
        wake();
      }
    })();
  }

  while (pending > 0 || queue.length) {
    if (queue.length) {
      yield queue.shift();
      continue;
    }
    await new Promise(resolve => { notify = resolve; });
  }

  if (lastError && seen.size === 0) throw lastError;
}

async function downloadToFile(videoUrl, referer) {
  const filePath = path.join(
    os.tmpdir(),
    `autodl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`
  );

  const response = await axios.get(videoUrl, {
    responseType: "stream",
    timeout: 180000,
    maxRedirects: 5,
    headers: { "User-Agent": UA, Referer: referer }
  });

  const declared = Number(response.headers["content-length"] || 0);
  if (declared > MAX_BYTES) {
    response.data.destroy();
    throw new Error(`Video is ${(declared / 1024 / 1024).toFixed(1)} MB, over the 100 MB limit`);
  }

  let received = 0;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(filePath);
    response.data.on("data", chunk => {
      received += chunk.length;
      if (received > MAX_BYTES) {
        response.data.destroy();
        out.destroy();
        reject(new Error("Video is over the 100 MB limit"));
      }
    });
    response.data.on("error", reject);
    out.on("error", reject);
    out.on("finish", resolve);
    response.data.pipe(out);
  }).catch(error => {
    fs.unlink(filePath, () => {});
    throw error;
  });

  if (!received) {
    fs.unlink(filePath, () => {});
    throw new Error("Downloaded file is empty");
  }

  return { filePath, bytes: received };
}

const recent = new Map();

async function processLink(url, { api, event, message }) {
  const platform = detectPlatform(url);
  if (!platform) return false;

  const dedupeKey = `${event.threadID}|${url}`;
  if (Date.now() - (recent.get(dedupeKey) || 0) < 60000) return true;
  recent.set(dedupeKey, Date.now());

  const started = Date.now();
  let statusID = null;
  try {
    const status = await message.reply("⏳ Downloading...");
    statusID = status?.messageID;
  } catch {}

  const editStatus = text => {
    if (!statusID) return;
    try { api.editMessage(text, statusID); } catch {}
  };

  const cleanUrl = normalizeUrl(url);
  let lastError = null;
  let fallbackMedia = null;

  try {
    for await (const media of mediaCandidates(cleanUrl, platform)) {
      fallbackMedia = fallbackMedia || media;
      let filePath = null;
      try {
        editStatus("✅ Download completed!\n⏳ Uploading media...");
        const downloaded = await downloadToFile(
          media.videoUrl,
          platform.name === "TikTok" ? "https://www.tiktok.com/" : cleanUrl
        );
        filePath = downloaded.filePath;

        const speed = ((Date.now() - started) / 1000).toFixed(2);
        const title = (media.title || "No title").replace(/\s+/g, " ").slice(0, 300);
        const author = media.author || "Unknown";
        const body =
          `╭━〔 ✅ 𝐀𝐮𝐭𝐨 𝐃𝐨𝐰𝐧𝐥𝐨𝐚𝐝 〕━╮\n` +
          `┃ 📌 Title     : ${title}\n` +
          `┃ 🌐 Platform  : ${platform.styled}\n` +
          `┃ 👤 Author    : ${author}\n` +
          `┃ ⚡ Speed     : ${speed}s\n` +
          `╰━━━━━━━━━━━━━━━━╯\n` +
          FOOTER;

        // Upload retry: Messenger sometimes drops the first attempt.
        let sent = false;
        for (let i = 0; i < 2 && !sent; i++) {
          try {
            await api.sendMessage(
              { body, attachment: fs.createReadStream(filePath) },
              event.threadID,
              null,
              event.messageID
            );
            sent = true;
          } catch (sendError) {
            lastError = sendError;
            console.log(`[AutoDL] upload attempt ${i + 1} failed: ${sendError?.message || sendError}`);
            if (i === 0) await sleep(2000);
          }
        }
        if (!sent) continue;

        if (statusID) api.unsendMessage(statusID).catch(() => {});
        console.log(`[AutoDL] ${platform.name} sent via ${media.provider} (${(downloaded.bytes / 1024 / 1024).toFixed(2)} MB, ${speed}s)`);
        return true;
      } catch (error) {
        lastError = error;
        console.log(`[AutoDL] ${media.provider} download failed: ${error?.message || error}`);
        editStatus("⏳ Trying another server...");
      } finally {
        if (filePath) fs.unlink(filePath, () => {});
      }
    }
  } catch (error) {
    lastError = error;
  }

  // Last resort: at least give the direct download link instead of failing.
  if (fallbackMedia?.videoUrl) {
    try {
      const title = (fallbackMedia.title || "No title").replace(/\s+/g, " ").slice(0, 300);
      await api.sendMessage(
        `╭━〔 ✅ 𝐀𝐮𝐭𝐨 𝐃𝐨𝐰𝐧𝐥𝐨𝐚𝐝 〕━╮\n` +
        `┃ 📌 Title     : ${title}\n` +
        `┃ 🌐 Platform  : ${platform.styled}\n` +
        `┃ 👤 Author    : ${fallbackMedia.author || "Unknown"}\n` +
        `╰━━━━━━━━━━━━━━━━╯\n` +
        `⬇️ Download link:\n${fallbackMedia.videoUrl}\n${FOOTER}`,
        event.threadID,
        null,
        event.messageID
      );
      if (statusID) api.unsendMessage(statusID).catch(() => {});
      console.log(`[AutoDL] ${platform.name} sent as direct link via ${fallbackMedia.provider}`);
      return true;
    } catch {}
  }

  console.log(`[AutoDL] failed: ${lastError?.message || lastError}`);
  editStatus(`❌ Download failed!\n${String(lastError?.message || lastError).slice(0, 200)}\n${FOOTER}`);

  return true;
}

const findUrl = text => {
  const match = String(text || "").match(/https?:\/\/[^\s]+/i);
  return match ? match[0].replace(/[)>.,]+$/, "") : null;
};

module.exports = {
  config: {
    name: "autodl",
    aliases: ["autodownload"],
    version: "3.0.0",
    author: "αкαѕн",
    countDown: 3,
    role: 0,
    description: { en: "Auto download video from TikTok/Facebook/Instagram/YouTube/X links (up to 100 MB)" },
    category: "media",
    guide: { en: "Send a video link, or {pn} <link>" }
  },

  onStart: async function (ctx) {
    const url = findUrl(ctx.args?.join(" ")) ||
      findUrl(ctx.event?.messageReply?.body);
    if (!url)
      return ctx.message.reply("❌ Please give a TikTok/Facebook/Instagram/YouTube/X video link.");
    if (!detectPlatform(url))
      return ctx.message.reply("❌ This platform is not supported yet.");
    return processLink(url, ctx);
  },

  onChat: async function (ctx) {
    const { event, api } = ctx;
    if (!event?.body || event.senderID === api.getCurrentUserID?.())
      return;
    const url = findUrl(event.body);
    if (url && detectPlatform(url))
      return processLink(url, ctx);
  }
};
