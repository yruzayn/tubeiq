/* TubeIQ — background service worker (MV3).
   Centralizes network calls so content scripts/popup avoid page-context CORS.
   Compliant-first: keyword autocomplete + the official YouTube Data API v3 (user
   key) do the heavy lifting. A timedtext/InnerTube transcript path is included as
   a best-effort fallback (no key, but fragile + ToS-gray — used sparingly). */
"use strict";

const DEFAULTS = {
  enabled: true,
  showWatch: true,
  showChannel: true,
  showSearch: true,
  collapsed: false,
  apiKey: "",
  badges: true,
  subBadges: true,
  masthead: false,
  myChannel: "",
  niche: "",
  vphBackend: "", // optional self-hosted VPH backend (Cloudflare Worker URL)
};

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.sync.get(DEFAULTS, (cur) => chrome.storage.sync.set(Object.assign({}, DEFAULTS, cur)));
});

function getApiKey() {
  return new Promise((res) => chrome.storage.sync.get({ apiKey: "" }, (s) => res((s && s.apiKey) || "")));
}
const num = (v) => (v == null ? null : Number(v));

function parseHuman(str) {
  if (str == null) return null;
  const s = String(str).replace(/,/g, "").trim();
  const m = s.match(/([\d.]+)\s*([kmb])?/i);
  if (!m) return null;
  let n = parseFloat(m[1]);
  if (isNaN(n)) return null;
  const u = (m[2] || "").toLowerCase();
  if (u === "k") n *= 1e3; else if (u === "m") n *= 1e6; else if (u === "b") n *= 1e9;
  return Math.round(n);
}

/* ---------- channel stats: subscriber count etc. (no key needed) ----------
   Used by the masthead strip and the home-feed sub-count badges. Prefers the
   Data API when a key is set; otherwise fetches the PUBLIC channel page once
   and reads the subscriber count out of the embedded data. Cached aggressively. */
let chanCache = Object.create(null); // target -> { ok, subs, videoCount, totalViews, title, latest, t }
let chanCacheLoaded = false, chanSaveTimer = null;
const CHAN_TTL = 7 * 24 * 3600 * 1000; // 7 days (persisted across sessions)
function loadChanCache() {
  return new Promise((res) => { try { chrome.storage.local.get({ tiq_chan: {} }, (s) => res((s && s.tiq_chan) || {})); } catch (e) { res({}); } });
}
function saveChanCache() {
  if (chanSaveTimer) return;
  chanSaveTimer = setTimeout(() => {
    chanSaveTimer = null;
    // prune stale entries before persisting
    const now = Date.now();
    for (const k in chanCache) if (now - chanCache[k].t > CHAN_TTL) delete chanCache[k];
    try { chrome.storage.local.set({ tiq_chan: chanCache }); } catch (e) {}
  }, 2500);
}

async function channelStats(target, fresh) {
  if (!target) return { ok: false };
  if (!chanCacheLoaded) { try { chanCache = Object.assign(await loadChanCache(), chanCache); } catch (e) {} chanCacheLoaded = true; }
  const cached = chanCache[target];
  // Your own channel (masthead) wants ~hourly freshness; the 7-day cache is for the
  // many OTHER channels shown as thumbnail sub-badges, where staleness saves quota.
  const ttl = fresh ? 60 * 60 * 1000 : CHAN_TTL;
  if (cached && cached.ok && Date.now() - cached.t < ttl) return cached;

  let out = { ok: false, t: Date.now() };
  const key = await getApiKey();
  if (key) {
    try {
      const r = await ytChannelFull(target, 1);
      if (r && r.ok && r.channel) {
        out = {
          ok: true, subs: r.channel.subs, videoCount: r.channel.videoCount,
          totalViews: r.channel.totalViews, title: r.channel.title,
          latest: (r.videos || [])[0] || null, t: Date.now(),
        };
      }
    } catch (e) {}
  }
  if (!out.ok) {
    // Fallback: GET the public /videos page (the Videos tab lists the channel's OWN
    // subscriber count first — no featured-channels section to pollute it). Speed
    // comes from the CALLER fetching channels in parallel + a 7-day cache, not from
    // a Range header (the browser ignores it). credentials:omit keeps it lighter
    // (~700KB) and cookie-free; hl=en forces English (fetch can't set Accept-Language).
    try {
      const base = /^UC[\w-]{20,}$/.test(target)
        ? "https://www.youtube.com/channel/" + target
        : "https://www.youtube.com/" + (target[0] === "@" ? target : "@" + target);
      const resp = await fetch(base + "/videos?hl=en&gl=US", { credentials: "omit" });
      if (resp.ok) {
        const html = await resp.text();
        const sm = html.match(/([\d,.]+\s*[KMB]?)\s+subscribers?/i);
        const tm = html.match(/<title>([^<]+?)\s*-\s*YouTube<\/title>/i);
        const subs = sm ? parseHuman(sm[1]) : null;
        // videoCount intentionally null here: the first "N videos" match in the raw
        // HTML is an i18n/plural string, not the channel's count. (API path has it.)
        if (subs != null) out = { ok: true, subs, videoCount: null, totalViews: null, title: tm ? tm[1] : null, latest: null, t: Date.now() };
      }
    } catch (e) {}
  }
  chanCache[target] = out;
  if (out.ok) saveChanCache();
  return out;
}

/* ---------- keyword autocomplete (no key needed) ---------- */
async function suggest(q) {
  const url =
    "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=en&q=" + encodeURIComponent(q);
  const r = await fetch(url, { credentials: "omit" });
  if (!r.ok) throw new Error("suggest HTTP " + r.status);
  const data = await r.json();
  const list = Array.isArray(data) && Array.isArray(data[1]) ? data[1] : [];
  return list.filter((s) => typeof s === "string").slice(0, 15);
}

/* ---------- YouTube Data API v3 (compliant; needs user key) ---------- */
async function api(path, params) {
  const key = await getApiKey();
  if (!key) return { __nokey: true };
  const qs = new URLSearchParams(Object.assign({ key }, params)).toString();
  const r = await fetch("https://www.googleapis.com/youtube/v3/" + path + "?" + qs);
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.message) || "HTTP " + r.status);
  return j;
}

async function ytVideo(videoId) {
  const j = await api("videos", { part: "statistics", id: videoId });
  if (j.__nokey) return { ok: false, error: "no api key" };
  const st = j.items && j.items[0] && j.items[0].statistics;
  if (!st) return { ok: false, error: "no data" };
  return { ok: true, viewCount: num(st.viewCount), likeCount: num(st.likeCount), commentCount: num(st.commentCount) };
}

async function ytChannel(channelId) {
  const j = await api("channels", { part: "statistics,snippet", id: channelId });
  if (j.__nokey) return { ok: false, error: "no api key" };
  const item = j.items && j.items[0];
  if (!item) return { ok: false, error: "no data" };
  const st = item.statistics || {};
  return {
    ok: true,
    subscriberCount: st.hiddenSubscriberCount ? null : num(st.subscriberCount),
    viewCount: num(st.viewCount),
    videoCount: num(st.videoCount),
    country: (item.snippet && item.snippet.country) || null,
    title: (item.snippet && item.snippet.title) || null,
  };
}

/* Batch subscriber counts for the home/search overlay (50 ids per call). */
async function ytSubs(ids) {
  const out = {};
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    let j;
    try { j = await api("channels", { part: "statistics", id: batch.join(",") }); }
    catch (e) { break; } // keep whatever we already resolved instead of going blank
    if (j.__nokey) return i === 0 ? { ok: false, error: "no api key" } : { ok: true, subs: out };
    (j.items || []).forEach((it) => {
      out[it.id] = it.statistics && !it.statistics.hiddenSubscriberCount ? num(it.statistics.subscriberCount) : null;
    });
  }
  return { ok: true, subs: out };
}

/* Resolve a channel (by @handle, UC id, or /channel URL) + its recent uploads. */
function isoDurationToSec(iso) {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso || "");
  if (!m) return null;
  return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
}
async function ytChannelFull(target, max) {
  max = Math.min(max || 200, 500);
  const params = /^UC[\w-]{20,}$/.test(target)
    ? { id: target }
    : { forHandle: target.replace(/^@?/, "@") };
  const cj = await api("channels", Object.assign({ part: "snippet,statistics,brandingSettings,contentDetails" }, params));
  if (cj.__nokey) return { ok: false, error: "no api key" };
  const ch = cj.items && cj.items[0];
  if (!ch) return { ok: false, error: "channel not found" };
  const uploads = ch.contentDetails && ch.contentDetails.relatedPlaylists && ch.contentDetails.relatedPlaylists.uploads;
  const channel = {
    channelId: ch.id,
    title: ch.snippet.title,
    handle: ch.snippet.customUrl || null,
    description: ch.snippet.description || "",
    country: ch.snippet.country || null,
    publishedAt: ch.snippet.publishedAt || null,
    avatar: (ch.snippet.thumbnails && ((ch.snippet.thumbnails.high || ch.snippet.thumbnails.default || {}).url)) || null,
    banner: (ch.brandingSettings && ch.brandingSettings.image && ch.brandingSettings.image.bannerExternalUrl) || null,
    keywords: (ch.brandingSettings && ch.brandingSettings.channel && ch.brandingSettings.channel.keywords) || "",
    subs: ch.statistics && !ch.statistics.hiddenSubscriberCount ? num(ch.statistics.subscriberCount) : null,
    totalViews: num(ch.statistics && ch.statistics.viewCount),
    videoCount: num(ch.statistics && ch.statistics.videoCount),
  };
  const videos = [];
  if (uploads) {
    let pageToken = "";
    while (videos.length < max) {
      let pj, vj;
      try {
        pj = await api("playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: 50, pageToken });
        if (pj.__nokey) break;
        const ids = (pj.items || []).map((it) => it.contentDetails.videoId).filter(Boolean);
        if (!ids.length) break;
        vj = await api("videos", { part: "snippet,statistics,contentDetails", id: ids.join(",") });
      } catch (e) { break; } // return the channel + whatever videos we already have
      (vj.items || []).forEach((v) => {
        const dur = isoDurationToSec(v.contentDetails && v.contentDetails.duration);
        videos.push({
          videoId: v.id,
          title: v.snippet.title,
          description: v.snippet.description || "",
          tags: v.snippet.tags || [],
          publishedAt: v.snippet.publishedAt,
          durationSec: dur,
          isShort: dur != null && dur <= 60,
          views: num(v.statistics && v.statistics.viewCount),
          likes: num(v.statistics && v.statistics.likeCount),
          comments: num(v.statistics && v.statistics.commentCount),
          thumb: "https://i.ytimg.com/vi/" + v.id + "/hqdefault.jpg",
        });
      });
      pageToken = pj.nextPageToken || "";
      if (!pageToken) break;
    }
  }
  return { ok: true, channel, videos };
}

/* ---------- VPH backend (optional, self-hosted) ----------
   Sends the view counts the overlay sees (crowdsource) and reads back MEASURED
   recent VPH the backend computed from its time-series. Routed through the SW so
   the cross-origin call isn't blocked by youtube.com's connect-src CSP. The URL
   is user-configured; only public {videoId, viewCount} leave the browser. */
function getVphBase() {
  return new Promise((res) =>
    chrome.storage.sync.get({ vphBackend: "" }, (s) => res(((s && s.vphBackend) || "").trim().replace(/\/+$/, "")))
  );
}
async function vphSync(items, ids) {
  const base = await getVphBase();
  if (!/^https:\/\/[\w.-]+/.test(base)) return { ok: false, off: true };
  if (Array.isArray(items) && items.length) {
    try {
      await fetch(base + "/snapshot", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: items.slice(0, 80) }),
      });
    } catch (e) {}
  }
  let vph = {};
  if (Array.isArray(ids) && ids.length) {
    try {
      const r = await fetch(base + "/vph", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ids.slice(0, 80) }),
      });
      const j = await r.json();
      vph = (j && j.vph) || {};
    } catch (e) {}
  }
  return { ok: true, vph };
}

/* Register the channels the user actually cares about (their subscriptions, read
   in-session by the content script) so the backend proactively tracks their
   uploads' VPH. Only public UC channel IDs leave the browser. */
async function trackChannels(channels) {
  const base = await getVphBase();
  if (!/^https:\/\/[\w.-]+/.test(base)) return { ok: false, off: true };
  const ids = Array.isArray(channels) ? channels.filter((c) => /^UC[\w-]{22}$/.test(c)).slice(0, 400) : [];
  if (!ids.length) return { ok: true, tracked: 0 };
  try {
    const r = await fetch(base + "/track", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channels: ids }),
    });
    const j = await r.json();
    return { ok: true, tracked: (j && j.tracked) || 0 };
  } catch (e) { return { ok: false }; }
}

/* Channel "views gained" — accurate, from the backend's channel-view time-series. */
async function channelGained(channelId) {
  const base = await getVphBase();
  if (!/^https:\/\/[\w.-]+/.test(base)) return { ok: false, off: true };
  if (!/^UC[\w-]{22}$/.test(String(channelId))) return { ok: false };
  try {
    const r = await fetch(base + "/channel-views", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [channelId] }),
    });
    const j = await r.json();
    return { ok: true, stat: (j && j.stats && j.stats[channelId]) || null };
  } catch (e) { return { ok: false }; }
}

/* Transcripts are now fetched IN-SESSION by the content script (src/content/
   transcript.js) so requests inherit the page's cookies + PO token. The old
   cold service-worker fetch path (which got empty-200s on PO-token-gated
   captions) was removed — do not reintroduce a bg() transcript route here. */

/* ---------- router ---------- */
chrome.runtime.onMessage.addListener((msg, sender, send) => {
  if (!msg || !msg.type) return;
  const run = (p) => { p.then(send).catch((e) => send({ ok: false, error: String(e) })); return true; };

  switch (msg.type) {
    case "openOptions": chrome.runtime.openOptionsPage(); send({ ok: true }); return;
    case "suggest": return run(suggest(String(msg.q || "")).then((s) => ({ ok: true, suggestions: s })));
    case "ytVideo": return run(ytVideo(String(msg.videoId || "")));
    case "ytChannel": return run(ytChannel(String(msg.channelId || "")));
    case "ytSubs": return run(ytSubs(Array.isArray(msg.ids) ? msg.ids : []));
    case "ytChannelFull": return run(ytChannelFull(String(msg.target || ""), msg.max));
    case "channelStats": return run(channelStats(String(msg.target || ""), !!msg.fresh));
    case "vphSync": return run(vphSync(msg.items, msg.ids));
    case "trackChannels": return run(trackChannels(msg.channels));
    case "channelGained": return run(channelGained(msg.id));
    case "fetchImages": return run(fetchImages(Array.isArray(msg.urls) ? msg.urls : []));
    case "scrapeTranscripts": return run(scrapeTranscripts(Array.isArray(msg.ids) ? msg.ids : []));
    case "tiqScrapeResult": resolveScrape(String(msg.videoId || ""), msg.text || "", sender.tab && sender.tab.id); send({ ok: true }); return;
  }
});

/* Fetch images (thumbnails / avatar / banner) as base64 — the SW has host_permissions
   so it can read cross-origin image bytes the content script can't (CORS). Used by the
   AI export to embed real images in the ZIP + the videos overview. */
async function fetchImages(urls) {
  const list = urls.slice(0, 400);
  const images = await Promise.all(list.map(async (u) => {
    try {
      const r = await fetch(u);
      if (!r.ok) return { url: u, ok: false };
      const bytes = new Uint8Array(await r.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      const b64 = btoa(bin);
      const mime = (r.headers.get("content-type") || "image/jpeg").split(";")[0];
      return { url: u, ok: true, b64, mime };
    } catch (e) { return { url: u, ok: false }; }
  }));
  return { ok: true, images };
}

/* AI export — top-N transcript scraping via background helper tabs. YouTube walls every
   bulk transcript API (timedtext PO-token, /player UNPLAYABLE, get_transcript FAILED_
   PRECONDITION), so the only reliable path is to let YouTube RENDER each transcript:
   open the watch page in a BACKGROUND tab (#tiqxscrape), the content script reads the
   rendered panel and posts it back (tiqScrapeResult), then we close the tab. */
const scrapeJobs = new Map(); // videoId -> { resolve, tabId, timer }
function resolveScrape(videoId, text, tabId) {
  const job = scrapeJobs.get(videoId);
  if (job) { clearTimeout(job.timer); scrapeJobs.delete(videoId); try { chrome.tabs.remove(job.tabId); } catch (e) {} job.resolve(text || ""); }
  else if (tabId) { try { chrome.tabs.remove(tabId); } catch (e) {} } // a late / duplicate report
}
function scrapeOne(videoId, windowId) {
  return new Promise((resolve) => {
    const o = { url: "https://www.youtube.com/watch?v=" + videoId + "&tiqxscrape=1#tiqxscrape", active: true };
    if (windowId) o.windowId = windowId;
    chrome.tabs.create(o, (tab) => {
      if (chrome.runtime.lastError || !tab) return resolve("");
      const timer = setTimeout(() => { scrapeJobs.delete(videoId); try { chrome.tabs.remove(tab.id); } catch (e) {} resolve(""); }, 30000);
      scrapeJobs.set(videoId, { resolve, tabId: tab.id, timer });
    });
  });
}
async function scrapeTranscripts(ids) {
  // YouTube only FETCHES the transcript for a VISIBLE tab (hidden tabs never call
  // get_transcript), so we use a small focused popup window and cycle its one visible
  // tab through the videos. inject_main captures YouTube's get_transcript response the
  // instant it fires — so each video is ~a few seconds, not a DOM-render wait.
  const list = [...new Set(ids.filter((x) => /^[\w-]{11}$/.test(x)))].slice(0, 20);
  const out = {};
  if (!list.length) return { ok: true, transcripts: out };
  const wid = await new Promise((res) => {
    try { chrome.windows.create({ url: "about:blank", focused: true, type: "popup", width: 480, height: 400, top: 24, left: 24 }, (w) => res((w && w.id) || null)); }
    catch (e) { res(null); }
  });
  for (const id of list) out[id] = await scrapeOne(id, wid);
  if (wid) { try { chrome.windows.remove(wid); } catch (e) {} }
  return { ok: true, transcripts: out };
}
