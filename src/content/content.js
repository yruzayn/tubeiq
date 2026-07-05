/* TubeIQ — content orchestrator (isolated world).
   Detects the YouTube route, merges MAIN-world data (postMessage) with live DOM
   scraping, computes vidIQ-style metrics, and mounts the panel via TIQUI.
   Re-runs on SPA navigation and staggered retries (YouTube hydrates late).

   Trust note: data from inject_main arrives via window.postMessage from the
   page's MAIN world, which shares the window with untrusted page scripts. It is
   therefore treated as untrusted: every string is HTML-escaped in ui.js and
   numbers are formatted, never eval'd. The API key is never loaded here — only a
   boolean (hasApiKey); the key lives in the service worker / storage. */
(function () {
  "use strict";
  const F = globalThis.TIQFormat;
  const SEO = globalThis.TIQSeo;
  const UI = globalThis.TIQUI;
  const Cards = globalThis.TIQCards;
  const Outlier = globalThis.TIQOutlier;
  const Est = globalThis.TIQEstimate;
  const Badges = globalThis.TIQBadges;
  const Masthead = globalThis.TIQMasthead;
  const Exporter = globalThis.TIQExport;
  const Transcript = globalThis.TIQTranscript;
  const Inline = globalThis.TIQInline;
  const MAIN_SRC = "tubeiq-main";

  let settings = {
    enabled: true, showWatch: true, showChannel: true, showSearch: true,
    collapsed: false, hasApiKey: false,
    badges: true, subBadges: true, masthead: false, myChannel: "", niche: "", audienceGeo: "us", vphBackend: "",
  };
  let latestMain = null; // last payload from inject_main
  const feedChanSent = new Set(); // home-feed channel IDs already sent to /track this session
  let lastData = null; // last computed model (for popup)
  let mountEl = null; // container our host currently lives in
  let renderTimer = null;
  let staggerTimers = []; // tracked so repeated schedules coalesce
  let renderState = { sig: null, container: null }; // memo: skip identical repaints
  let videoApiCache = Object.create(null); // videoId -> successful ytVideo result
  let videoApiAttempt = Object.create(null); // videoId -> last attempt ms (throttle failed retries)
  let channelVidsCache = Object.create(null); // channel target -> {channel, videos} (for baselines/length/freq)
  let lastSuggestQuery = null; // dedupe auto keyword fetches

  /* ---------- chrome glue (defensive: context can be invalidated) ---------- */
  function safe(fn) { try { return fn(); } catch (e) { return undefined; } }
  function bg(msg) {
    return new Promise((res) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r); });
      } catch (e) { res(null); }
    });
  }

  // Helper-tab transcript scrape mode: the service worker opens watch?v=ID#tiqxscrape
  // in a BACKGROUND tab purely so YouTube renders the transcript itself (the only
  // un-walled path); we read it and report back, then the SW closes the tab. Do ONLY
  // this — no panels, badges, observers, or tracking. Used by the AI export.
  if ((location.search + location.hash).indexOf("tiqxscrape") >= 0 && /\/watch/.test(location.pathname) && Transcript) {
    (async () => {
      const vid = (location.search.match(/[?&]v=([\w-]{11})/) || [])[1] || "";
      const mute = setInterval(() => { try { document.querySelectorAll("video").forEach((v) => { v.muted = true; v.pause(); }); } catch (e) {} }, 400);
      let captured = "";
      window.addEventListener("message", (e) => {
        if (e.source === window && e.data && e.data.source === "tubeiq-xscript" && e.data.body) captured = e.data.body;
      });
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      let text = "", opened = false;
      // Open the transcript panel (fires YouTube's get_transcript, which inject_main
      // captures) — then poll the captured response FIRST (fast, network isn't throttled),
      // the rendered DOM segments SECOND (fallback). ~25s budget.
      for (let i = 0; i < 36 && !text; i++) {
        if (!opened) { try { opened = Transcript.openTranscriptPanel(); } catch (e) {} }
        await sleep(700);
        if (captured) { try { text = Transcript.parseGetTranscript(captured); } catch (e) {} }
        if (!text) { try { text = Transcript.readSegments(); } catch (e) {} }
      }
      clearInterval(mute);
      bg({ type: "tiqScrapeResult", videoId: vid, text: text });
    })();
    return;
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.cssText = "position:fixed;opacity:0;left:-9999px";
      document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
      return true;
    } catch (e) { return false; }
  }

  /* ---------- routing ---------- */
  function getRoute() {
    const p = location.pathname;
    if (p === "/watch") return "watch";
    if (p.startsWith("/shorts/")) return "shorts";
    if (p === "/results") return "search";
    if (/^\/(@[^/]+|channel\/|c\/|user\/)/.test(p)) return "channel";
    return null;
  }
  function videoIdFromUrl() {
    if (location.pathname.startsWith("/shorts/")) return location.pathname.split("/")[2] || null;
    return new URLSearchParams(location.search).get("v");
  }
  function pathOf(href) { try { return new URL(href).pathname; } catch (e) { return null; } }

  /* ---------- DOM scrapers (fallbacks / data not in player response) ---------- */
  function scrapeLikes() {
    const sels = [
      "like-button-view-model button",
      "ytd-segmented-like-dislike-button-renderer #like-button button",
      "#top-level-buttons-computed button",
      'button[aria-label*="like this video" i]',
    ];
    for (const sel of sels) {
      for (const b of document.querySelectorAll(sel)) {
        const al = b.getAttribute("aria-label") || "";
        if (/dislike/i.test(al)) continue;
        const m = al.match(/along with ([\d.,]+)/i) || al.match(/([\d.,]+)\s+(?:likes|other)/i);
        if (m) { const n = F.parseHuman(m[1]); if (n) return n; }
        const txt = (b.textContent || "").trim();
        if (/^[\d.,]+\s*[KMB]?$/i.test(txt)) { const n = F.parseHuman(txt); if (n) return n; }
      }
    }
    return null;
  }
  function scrapeComments() {
    const sels = [
      "ytd-comments-header-renderer #count .count-text",
      "ytd-comments-header-renderer #count yt-formatted-string",
      "ytd-comments-header-renderer #count",
      "#comments #count",
    ];
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (el) { const m = (el.textContent || "").match(/([\d.,]+)/); if (m) { const n = F.parseHuman(m[1]); if (n != null) return n; } }
    }
    return null;
  }
  function scrapeOwnerSubs() {
    const sels = ["#owner #subscriber-count", "ytd-video-owner-renderer #owner-sub-count", "#upload-info #owner-sub-count"];
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (el) { const m = (el.textContent || "").match(/([\d.,]+\s*[KMB]?)\s*subscriber/i); if (m) return F.parseHuman(m[1]); }
    }
    return null;
  }
  function scrapeChannel() {
    const out = {};
    const header =
      document.querySelector("#page-header, ytd-c4-tabbed-header-renderer, #channel-header") || { innerText: "" };
    const txt = (header.innerText || "").replace(/ /g, " ");
    let m = txt.match(/([\d.,]+\s*[KMB]?)\s+subscribers?/i); if (m) out.subs = F.parseHuman(m[1]);
    m = txt.match(/([\d.,]+\s*[KMB]?)\s+videos?/i); if (m) out.videoCount = F.parseHuman(m[1]);
    // total channel views is NOT on a channel page (only per-video counts) — leave it to the Data API.
    const nameEl = document.querySelector(
      "#page-header h1, yt-dynamic-text-view-model h1, ytd-channel-name #text, #channel-header #channel-name #text"
    );
    if (nameEl) out.name = (nameEl.textContent || "").trim();
    return out;
  }

  /* ---------- mounting ---------- */
  function destroyPanel() {
    document.querySelectorAll("#tubeiq-host").forEach((e) => e.remove());
    const f = document.getElementById("tubeiq-float");
    if (f) f.remove();
    mountEl = null;
    renderState = { sig: null, container: null };
  }
  function floatContainer() {
    let fc = document.getElementById("tubeiq-float");
    if (!fc) {
      fc = document.createElement("div");
      fc.id = "tubeiq-float";
      fc.style.cssText =
        "position:fixed;bottom:16px;right:16px;width:332px;max-width:92vw;max-height:82vh;overflow:auto;z-index:2147483000;";
      document.body.appendChild(fc);
    }
    return fc;
  }
  function getShadow(container) {
    if (mountEl && mountEl !== container) destroyPanel();
    mountEl = container;
    return UI.ensureHost(container);
  }
  /* Skip a repaint if the same model already shows in the same container. */
  function unchanged(container, sig) {
    return renderState.container === container && renderState.sig === sig;
  }

  /* ---------- feature helpers ---------- */
  async function downloadThumb(videoId, btn) {
    if (!videoId) { UI.flash(btn, "No video"); return; }
    UI.flash(btn, "Saving…");
    for (const q of ["maxresdefault", "hqdefault"]) {
      try {
        const r = await fetch("https://i.ytimg.com/vi/" + videoId + "/" + q + ".jpg");
        if (!r.ok) continue;
        const blob = await r.blob();
        if (blob.size < 1500) continue; // YouTube serves a tiny placeholder when maxres is missing
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = videoId + "-" + q + ".jpg";
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
        UI.flash(btn, "Saved!");
        return;
      } catch (e) {}
    }
    UI.flash(btn, "Failed");
  }

  async function copyTranscript(btn) {
    const vid = videoIdFromUrl();
    if (!vid) { UI.flash(btn, "No video"); return; }
    UI.flash(btn, "Fetching…");
    // Only reuse the page's caption tracks when they belong to the on-screen video
    // (latestMain can lag by a beat right after an SPA navigation).
    const w = latestMain && latestMain.watch;
    const tracks = w && w.videoId === vid ? w.captionTracks : null;
    const r = Transcript
      ? await Transcript.get(vid, { captionTracks: tracks, cfg: latestMain && latestMain.cfg, allowDom: true })
      : { ok: false };
    if (r && r.ok) { await copy(r.text); UI.flash(btn, "Copied!"); }
    else if (r && r.reason === "no-panel") UI.flash(btn, "Opened — click again");
    else UI.flash(btn, r && r.reason === "restricted" ? "Blocked" : "No transcript");
  }

  async function getChannelVideos(target) {
    if (!target || !settings.hasApiKey) return null;
    if (target in channelVidsCache) return channelVidsCache[target];
    const r = await bg({ type: "ytChannelFull", target, max: 60 });
    if (r && r.ok) {
      channelVidsCache[target] = r;
      if (r.channel && r.channel.channelId) channelVidsCache[r.channel.channelId] = r; // share across handle/id keys
      return r;
    }
    return null; // don't poison the key on failure — let a later pass retry
  }

  function nicheFor(text) { return settings.niche || Est.nicheFromCategory(text || ""); }

  function computeFreq(vids) {
    const times = vids
      .map((v) => (v.publishedAt ? Date.parse(v.publishedAt) : v.ageDays != null ? Date.now() - v.ageDays * 864e5 : null))
      .filter((t) => t);
    if (times.length < 2) return null;
    const span = (Math.max.apply(null, times) - Math.min.apply(null, times)) / 864e5;
    return span > 0 ? (times.length - 1) / (span / 7) : null;
  }

  function monetizationSignals(subs) {
    const q = (sel) => document.querySelector(sel);
    // Strict: the actual membership ("Join") button only — avoids false positives
    // from the word "Join" appearing elsewhere on the page.
    const hasJoin = !!q('ytd-sponsor-button-renderer, #sponsor-button, yt-button-shape[aria-label*="Join this channel" i], button[aria-label*="Join this channel" i]');
    const hasStore = !!q('a[href$="/store"], yt-tab-shape[tab-title="Store"], tp-yt-paper-tab[aria-label="Store" i]');
    const hasSuperThanks = !!q('#super-thanks-button, button[aria-label*="Thanks" i]');
    const adsSeen = !!(latestMain && latestMain.watch && latestMain.watch.adsSeen);
    return { hasJoin, hasStore, hasSuperThanks, adsSeen, subs, meetsThreshold: subs != null && subs >= 1000 };
  }

  // Real monetization signal: a video's watch-page HTML embeds a
  // `[{"key":"yt_ad","value":"…"}]` player-config entry ONLY when the video serves
  // ads (i.e. the channel is monetized). Sample a few of the channel's videos
  // (first / 25% / 50% / 75% / last), fetch each same-origin, and early-exit on the
  // first monetized one. Gated to 1,000+ subs; cached 7 days (the fetches are heavy).
  const monMem = Object.create(null);
  const monPending = Object.create(null);
  function channelVideosUrl(key) {
    if (!key) return null;
    return /^UC[\w-]{10,}$/.test(key)
      ? "https://www.youtube.com/channel/" + key + "/videos"
      : "https://www.youtube.com/" + key.replace(/^@?/, "@") + "/videos";
  }
  // Bump when the monetization algorithm changes — cached verdicts tagged with an
  // older value are ignored, so a stale "Not monetized" can't survive a logic fix.
  const MON_ALGO = 7;
  const MON_REVALIDATE_MS = 30 * 60 * 1000; // re-verify a cached verdict if it's older than this
  // Real monetization verdict (Nexlev-style). Shows the cached verdict INSTANTLY, then
  // RE-CHECKS in the background and live-updates the pill if the status CHANGED — so a
  // channel that later demonetized can't keep showing "Monetized". Dedupes per channel.
  function checkMonetizationByAds(key, videoIds, subs, onUpdate) {
    if (key && monMem[key]) return Promise.resolve(monMem[key]);
    if (key && monPending[key]) return monPending[key];
    const p = new Promise((resolve) => {
      if (!key) return resolve(null);
      let resolved = false, shown = null;
      const show = (v) => { if (!resolved) { resolved = true; shown = v; resolve(v); } };
      const finish = (v) => {
        // Cache only definitive verdicts — never "Can't check" (a transient failure re-checks).
        if (v && v.status !== "unknown") {
          monMem[key] = v;
          safe(() => chrome.storage.local.get({ tiq_mon2: {} }, (s) => {
            const all = (s && s.tiq_mon2) || {}; all[key] = { v, t: Date.now(), a: MON_ALGO };
            chrome.storage.local.set({ tiq_mon2: all });
          }));
        }
        if (!resolved) show(v);
        // a background re-check finished AFTER we showed a cached value → live-update if it changed
        else if (onUpdate && v && shown && v.status !== shown.status) onUpdate(v);
      };
      safe(() => chrome.storage.local.get({ tiq_mon2: {} }, async (s) => {
        const hit = ((s && s.tiq_mon2) || {})[key];
        if (hit && hit.a === MON_ALGO) {
          monMem[key] = hit.v;
          show(hit.v); // show the cached verdict instantly — no waiting
          if (Date.now() - hit.t < MON_REVALIDATE_MS) return; // verified recently → trust it
          // stale → fall through and RE-VERIFY in the background (updates via onUpdate if changed)
        }
        if (subs != null && subs < 1000) return finish({ status: "no", label: "Not monetized", reasons: ["under 1,000 subscribers"] });
        // Candidate video IDs: ALWAYS pull clean long-form IDs from the channel's
        // /videos page (the loaded grid can include Shorts / featured / wrong videos
        // → false "not monetized"). Fall back to the grid only if the fetch fails.
        let ids = [];
        try {
          const url = channelVideosUrl(key);
          if (url) {
            const html = await (await fetch(url, { credentials: "include" })).text();
            // Hardened sub-gate (in case the passed `subs` was null at call time): a
            // channel under 1,000 subs is not YPP-eligible for ad revenue, so any ads
            // on its videos are YouTube-served (YouTube keeps 100%) — NOT creator
            // monetization. yt_ad alone over-reports these; the sub floor corrects it.
            const sm = html.match(/([\d.,]+\s*[KMB]?)\s+subscribers/i);
            const htmlSubs = sm ? F.parseHuman(sm[1]) : null;
            if (htmlSubs != null && htmlSubs < 1000) return finish({ status: "no", label: "Not monetized", reasons: ["under 1,000 subscribers"] });
            ids = [...new Set([...html.matchAll(/"videoId":"([\w-]{11})"/g)].map((m) => m[1]))];
          }
        } catch (e) {}
        if (ids.length < 3) ids = (videoIds || []).filter(Boolean);
        if (!ids.length) return finish({ status: "unknown", label: "Can't check", reasons: ["no videos found"] });
        const n = ids.length;
        const pick = n <= 5 ? ids.slice() : [0, Math.floor(0.25 * n), Math.floor(0.5 * n), Math.floor(0.75 * n), n - 1].map((i) => ids[i]);
        let music = false, checked = 0;
        for (const vid of [...new Set(pick)]) {
          try {
            const html = await (await fetch("https://www.youtube.com/watch?v=" + vid, { credentials: "include" })).text();
            checked++;
            if (html.indexOf('"key":"yt_ad","value":"1"') !== -1) return finish({ status: "yes", label: "Monetized", reasons: ["ads serve on this channel's videos"] });
            if (html.indexOf('"richListHeaderRenderer":{"title":{"simpleText":"Music"') !== -1) music = true;
          } catch (e) {}
        }
        finish(checked ? { status: "no", label: "Not monetized", reasons: [music ? "music content" : "no ads on sampled videos"] } : { status: "unknown", label: "Can't check", reasons: ["couldn't fetch videos"] });
      }));
    });
    if (key) { monPending[key] = p; p.then(() => { delete monPending[key]; }); }
    return p;
  }

  function trackChannel(channelId, totalViews, subs) {
    if (!channelId || (totalViews == null && subs == null)) return;
    safe(() => chrome.storage.local.get({ tiq_hist: {} }, (s) => {
      const hist = (s && s.tiq_hist) || {};
      const arr = hist[channelId] || [];
      const last = arr[arr.length - 1];
      if (!last || Date.now() - last.t > 12 * 36e5) {
        arr.push({ t: Date.now(), v: totalViews, s: subs });
        while (arr.length > 40) arr.shift();
        hist[channelId] = arr;
        chrome.storage.local.set({ tiq_hist: hist });
      }
    }));
  }
  // Returns 7-day view gain (d7) and subscriber gain (s7) from local history.
  function getDeltas(channelId, totalViews, subs) {
    return new Promise((res) => {
      try {
        chrome.storage.local.get({ tiq_hist: {} }, (s) => {
          if (chrome.runtime.lastError) return res({ d7: null, s7: null });
          const arr = ((s && s.tiq_hist) || {})[channelId] || [];
          const cutoff = Date.now() - 7 * 864e5;
          let ref = null;
          for (const e of arr) if (e.t <= cutoff) ref = e;
          res({
            d7: ref && ref.v != null && totalViews != null ? Math.max(0, totalViews - ref.v) : null,
            s7: ref && ref.s != null && subs != null ? Math.max(0, subs - ref.s) : null,
          });
        });
      } catch (e) { res({ d7: null, s7: null }); }
    });
  }
  // Growth % of a gain vs the prior level; null if not meaningful.
  function pctStr(gain, current) {
    const base = current - gain;
    if (!base || base <= 0 || gain == null) return null;
    const p = (gain / base) * 100;
    return p > 0.009 ? (p >= 10 ? p.toFixed(1) : p.toFixed(2)) : null;
  }

  function handlers(extra) {
    return Object.assign(
      {
        collapsed: settings.collapsed,
        onToggle: (c) => saveSettings({ collapsed: c }),
        onOptions: () => bg({ type: "openOptions" }),
        onCopyTags: async (tags, btn) => {
          const ok = await copy(tags.join(", "));
          UI.flash(btn, ok ? "Copied!" : "Failed");
        },
        onCopyText: async (text, el) => { await copy(text); UI.flash(el, "copied"); },
        onThumb: (vid, btn) => downloadThumb(vid, btn),
        onTranscript: (btn) => copyTranscript(btn),
      },
      extra || {}
    );
  }

  // Per-video view tracking (client-side). YouTube only exposes a video's running
  // TOTAL view count — never a day-by-day history — so we snapshot the total once
  // per day in chrome.storage and derive daily gains ourselves. This means history
  // starts from the first time the user opens the video, NOT from its upload date.
  // Returns the [{d:'YYYY-MM-DD', v:views}, …] series for the video.
  function trackVideo(vid, views) {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get({ tiq_vidhist: {} }, (s) => {
          if (chrome.runtime.lastError) return resolve([]);
          const all = (s && s.tiq_vidhist) || {};
          const dt = new Date();
          const today = dt.getFullYear() + "-" + String(dt.getMonth() + 1).padStart(2, "0") + "-" + String(dt.getDate()).padStart(2, "0");
          let h = all[vid] || [];
          if (views != null && isFinite(views)) {
            const last = h[h.length - 1];
            if (last && last.d === today) last.v = views; // refresh today's reading
            else h.push({ d: today, v: views });
          }
          if (h.length > 90) h = h.slice(-90); // cap retained days
          all[vid] = h;
          const keys = Object.keys(all); // cap tracked videos (drop least-recent)
          if (keys.length > 250) {
            keys.sort((a, b) => (all[a][all[a].length - 1].d < all[b][all[b].length - 1].d ? -1 : 1));
            for (let i = 0; i < keys.length - 250; i++) delete all[keys[i]];
          }
          chrome.storage.local.set({ tiq_vidhist: all }, () => resolve(h));
        });
      } catch (e) { resolve([]); }
    });
  }

  // Watch-panel handlers: persist the revenue-estimator prefs (niche / audience)
  // and hand a ready-made prompt off to an AI (copy + open Claude).
  function watchHandlers() {
    return handlers({
      onEstPrefs: (prefs) => { if (prefs) saveSettings(prefs); },
      // Drive YouTube's built-in "Ask" (Gemini) to answer about this video and
      // return the answer text. Resolves {ok, answer} or {ok:false, reason}.
      onCheckAI: (promptText) =>
        globalThis.TIQAskAI ? globalThis.TIQAskAI.run(promptText) : Promise.resolve({ ok: false, reason: "unavailable" }),
      // Fallback handoff when Ask isn't available: copy a ready-made prompt + open Claude.
      onExplainAI: async (promptText, btn) => {
        const ok = await copy(promptText);
        try { window.open("https://claude.ai/new", "_blank", "noopener"); } catch (e) {}
        UI.flash(btn, ok ? "Copied — paste it" : "Open failed");
      },
    });
  }

  // Inject the exact upload TIME inline after YouTube's own absolute date
  // ("Jun 23, 2026" → "Jun 23, 2026 at 6:00 AM"), in the viewer's local timezone.
  // Idempotent + re-runs each render pass (YouTube re-renders #info on expand/collapse).
  function injectUploadTimeInline(iso) {
    let time = "";
    try { const d = new Date(iso); if (!isNaN(d.getTime())) time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: true }); } catch (e) {}
    if (!time) return;
    const datePat = /^[A-Z][a-z]{2,}\.?\s+\d{1,2},\s+\d{4}$/;
    document.querySelectorAll("ytd-watch-info-text yt-formatted-string, ytd-watch-metadata #info").forEach((info) => {
      const span = [...info.querySelectorAll("span")].find((s) => datePat.test((s.textContent || "").trim()));
      if (!span) return;
      const sib = span.nextElementSibling;
      if (sib && sib.classList && sib.classList.contains("tiq-uptime")) { sib.textContent = " at " + time; return; }
      const t = document.createElement("span");
      t.className = "tiq-uptime";
      t.textContent = " at " + time;
      span.insertAdjacentElement("afterend", t);
    });
  }

  /* ---------- render: watch / shorts ---------- */
  async function renderWatch(isShorts) {
    const vid = videoIdFromUrl();
    if (!vid) return;
    const w = latestMain && latestMain.watch && latestMain.watch.videoId === vid ? latestMain.watch : null;

    const title = (w && w.title) || document.title.replace(/ - YouTube$/, "");
    const description = (w && w.description) || "";
    const keywords = (w && w.keywords) || [];
    let viewCount = w && w.viewCount;
    let likes = latestMain && latestMain.likes != null ? latestMain.likes : scrapeLikes();
    let comments = scrapeComments();
    const subs = scrapeOwnerSubs();
    const publish = (w && (w.publishDate || w.uploadDate)) || null;
    if (publish) injectUploadTimeInline(publish);
    let apiUsed = false;

    // Optional YouTube Data API enrichment (exact counts). Successes are cached
    // permanently; failures aren't cached but are throttled to one retry / 30s
    // per video, so the staggered passes never hammer the API.
    if (settings.hasApiKey) {
      let r = videoApiCache[vid];
      if (r === undefined) {
        const now = Date.now();
        if (!videoApiAttempt[vid] || now - videoApiAttempt[vid] > 30000) {
          videoApiAttempt[vid] = now;
          const resp = await bg({ type: "ytVideo", videoId: vid });
          if (videoIdFromUrl() !== vid) return; // navigated away during await
          if (resp && resp.ok) { videoApiCache[vid] = resp; r = resp; }
        }
      }
      if (r && r.ok) {
        apiUsed = true;
        if (r.viewCount != null) viewCount = r.viewCount;
        if (r.likeCount != null) likes = r.likeCount;
        if (r.commentCount != null) comments = r.commentCount;
      }
    }

    const hours = publish ? F.hoursSince(publish) : null;
    const vph = hours && viewCount ? viewCount / hours : null;
    // Only report engagement / like rate when the inputs are actually known.
    const eng = viewCount && likes != null ? (likes + (comments || 0)) / viewCount : null;
    const likeRatio = viewCount && likes != null ? likes / viewCount : null;

    // Estimated revenue range (honest: ad-revenue only, labeled an estimate).
    // Audience geography (user setting) + video length + season factors. Season
    // applies only to fresh videos — an old video's views spread across the year,
    // so its season effect washes out to neutral.
    // Watch panel is per-video: auto-detect this video's niche, independent of the
    // global "my channel" niche (which is for the channel panel + export). A manual
    // pick in the panel is a transient override, not saved globally.
    const detectedNiche = Est.nicheFromCategory((w && w.category) || title || "");
    const niche = detectedNiche;
    const ageDays = hours != null ? hours / 24 : null;
    let pubMonth = null;
    if (publish && ageDays != null && ageDays < 90) {
      const d = new Date(publish);
      if (!isNaN(d.getTime())) pubMonth = d.getMonth();
    }
    const geo = settings.audienceGeo || "us";
    const lengthSeconds = w && w.lengthSeconds;
    const rev = viewCount != null ? Est.revenueRange(viewCount, niche, { geo, lengthSeconds, month: pubMonth }) : null;
    const revenue = rev && rev.lo != null ? Est.moneyRange(rev.lo, rev.hi) : null;

    // Outlier vs the channel's baseline (needs the API key to pull the catalog).
    let outlier = null;
    if (settings.hasApiKey && w && w.channelId) {
      const cv = await getChannelVideos(w.channelId);
      if (videoIdFromUrl() !== vid) return;
      if (cv && cv.videos && cv.videos.length) {
        const sc = Outlier.scoreVideo({ views: viewCount, isShort: isShorts }, cv.videos);
        if (sc.mult != null) outlier = { label: sc.bracket.label, color: sc.bracket.color, mult: sc.mult };
      }
    }

    if (Inline) Inline.setWatchStats({}); // removed the under-title VPH/VPD chips (clears any existing); stats live in the panel now

    // Watch panel docks in the right column when present; otherwise (early
    // hydration / Shorts) it floats. The render-memo means at most one
    // float->column upgrade happens, not a repeated flicker.
    const container = isShorts
      ? floatContainer()
      : document.querySelector("#secondary-inner") || document.querySelector("#secondary") || floatContainer();

    // niche/geo are NOT in the sig: the panel's two dropdowns recompute live in
    // place, so a pref change must not force a full panel rebuild (flicker).
    // Record today's view total + get the day-by-day series for this video.
    const history = await trackVideo(vid, viewCount);
    if (videoIdFromUrl() !== vid) return; // navigated away during the storage read

    const sig = `watch|${vid}|${viewCount}|${likes}|${comments}|${apiUsed}|${outlier ? outlier.label : ""}|${history.length}`;
    if (unchanged(container, sig)) return;

    const model = {
      videoId: vid, title, viewCount, likes, comments, lengthSeconds,
      keywords, subs, publishDate: publish, ageText: publish ? "Published " + F.timeAgo(publish) : "",
      uploadedAt: publish ? F.localDateTime(publish) : "",
      vph, vpd: vph != null ? vph * 24 : null, engagement: eng, likeRatio, apiUsed,
      outlier, revenue, est: rev, niche, nicheOverride: "", detectedNiche,
      geo, publishMonth: pubMonth, history,
      seo: SEO.analyze({ title, description, keywords }),
    };
    lastData = { route: isShorts ? "shorts" : "watch", model };
    UI.renderWatch(getShadow(container), model, watchHandlers());
    renderState = { container, sig };
  }

  /* ---------- render: channel ---------- */
  async function renderChannel() {
    const path = location.pathname;
    // Channel UI is an inline banner now — clear any leftover floating panel (e.g. from search).
    const staleFloat = document.getElementById("tubeiq-float");
    if (staleFloat) { staleFloat.remove(); mountEl = null; renderState = { sig: null, container: null }; }
    const c = scrapeChannel();
    // If this is YOUR channel (owner controls present), remember it + turn on the
    // top-bar strip — so "my channel stats in the top" works with zero setup.
    if (Exporter) {
      // Scope to the channel HEADER — querying the whole document would match the
      // global account menu's Studio link and wrongly claim a stranger's channel.
      const hdr = document.querySelector("#page-header, ytd-c4-tabbed-header-renderer, #channel-header");
      const owner = hdr && hdr.querySelector('a[href*="studio.youtube.com"]');
      const h = Exporter.targetFromUrl();
      if (owner && h && h[0] === "@" && settings.myChannel !== h) saveSettings({ myChannel: h, masthead: true });
    }
    // ytInitialData does NOT refresh across SPA navigations, so its channelId/title
    // can still be the PREVIOUS channel even though the URL changed (that made every
    // channel show the first channel's subscriber count). Trust it only if the href
    // matches AND its title matches the live header name; otherwise treat it as stale.
    const mainCh = latestMain && latestMain.channel && pathOf(latestMain.href) === path ? latestMain.channel : null;
    const nameOk = mainCh && (!mainCh.title || !c.name || mainCh.title.trim().toLowerCase() === c.name.trim().toLowerCase());
    let channelId = nameOk ? mainCh.channelId : null;
    let apiUsed = false;
    if (settings.hasApiKey && channelId) {
      const r = await bg({ type: "ytChannel", channelId });
      if (location.pathname !== path) return; // navigated away during await
      if (r && r.ok) {
        apiUsed = true;
        if (r.subscriberCount != null) c.subs = r.subscriberCount;
        if (r.videoCount != null) c.videoCount = r.videoCount;
        if (r.viewCount != null) c.totalViews = r.viewCount;
        if (r.country) c.country = r.country;
      }
    }
    if (c.totalViews != null && c.videoCount) c.avgViews = Math.round(c.totalViews / c.videoCount);
    c.apiUsed = apiUsed;

    // Video sample for averages — Data API catalog when keyed, else the loaded grid.
    const target = (Exporter && Exporter.targetFromUrl()) || channelId;
    let vids = null;
    if (settings.hasApiKey) {
      const cv = await getChannelVideos(target);
      if (location.pathname !== path) return;
      // getChannelVideos resolves the URL @handle, so its channel data is ALWAYS the
      // current channel — the reliable source when the ytInitialData id is stale.
      if (cv && cv.channel) {
        apiUsed = true;
        if (cv.channel.channelId) channelId = cv.channel.channelId;
        if (cv.channel.subs != null) c.subs = cv.channel.subs;
        if (cv.channel.videoCount != null) c.videoCount = cv.channel.videoCount;
        if (cv.channel.totalViews != null) c.totalViews = cv.channel.totalViews;
        if (cv.channel.country) c.country = cv.channel.country;
      }
      if (cv && cv.videos) vids = cv.videos;
    }
    if (!vids) vids = Cards.all().filter((x) => x.videoId);

    const longLens = vids.filter((v) => !v.isShort && v.durationSec).map((v) => v.durationSec);
    c.avgLength = longLens.length ? Math.round(longLens.reduce((a, b) => a + b, 0) / longLens.length) : null;
    c.freq = computeFreq(vids);

    // Recent average views from the visible/fetched uploads. (Channel-wide TOTAL
    // views isn't public without the API, so we never fake it from a video.)
    const sv = vids.map((v) => v.views).filter((v) => v != null);
    c.recentAvg = sv.length ? Math.round(sv.reduce((a, b) => a + b, 0) / sv.length) : null;

    // Monetization. A channel "Join" (membership) button is a DEFINITIVE positive —
    // memberships require YouTube Partner Program, so the channel is monetized.
    // Otherwise sample the channel's videos for the yt_ad ad-serving signal.
    // Must be a REAL, VISIBLE Join button with actual "Join" text/label — YouTube
    // keeps an empty, hidden #sponsor-button placeholder on EVERY channel, so a bare
    // selector false-positives (showed Monetized for non-membership channels).
    const hasJoin = [...document.querySelectorAll('ytd-sponsor-button-renderer, #sponsor-button, [aria-label*="Join this channel" i]')]
      .some((e) => e.offsetParent !== null && /join/i.test((e.getAttribute && e.getAttribute("aria-label")) || e.textContent || ""));
    if (hasJoin) {
      const m = { status: "yes", label: "Monetized", reasons: ["channel memberships (Join)"] };
      monMem[target] = m; c.monetization = m;
      if (Inline) Inline.setChannelMonetization(m);
    } else {
      if (Inline) Inline.setChannelMonetization(monMem[target] || { status: "checking", label: "Checking…" });
      // applyMon handles BOTH the initial verdict and a later background re-check that
      // found the status changed (demonetized etc.) — path-guarded so we never repaint
      // a channel the user already navigated away from.
      const applyMon = (mon) => {
        if (location.pathname !== path || !mon) return;
        c.monetization = mon;
        if (Inline) Inline.setChannelMonetization(mon);
      };
      checkMonetizationByAds(target, (vids || []).map((v) => v.videoId).filter(Boolean), c.subs, applyMon)
        .then((mon) => applyMon(mon || { status: "unknown", label: "Can't check" }));
    }

    // Monthly revenue estimate from recent output — a single conservative value
    // (vidIQ-style), geo- and length-adjusted, net of the monetized-view fraction.
    const recentAvg = c.recentAvg != null ? c.recentAvg : c.avgViews;
    if (recentAvg != null && c.freq != null) {
      const r = Est.revenueRange(recentAvg * c.freq * 4.33, nicheFor(c.name), {
        geo: settings.audienceGeo, lengthSeconds: c.avgLength,
      });
      c.revenue = Est.money(r.mid);
    }

    // Local growth tracking (YouTube doesn't expose deltas) — powers the green %
    // pills; they appear once a few days of history accumulate.
    if (channelId) {
      trackChannel(channelId, c.totalViews, c.subs);
      const d = await getDeltas(channelId, c.totalViews, c.subs);
      if (location.pathname !== path) return;
      c.delta7 = d.d7;
      if (c.delta7 != null && c.totalViews != null) c.viewsPct = pctStr(c.delta7, c.totalViews);
      if (d.s7 != null && c.subs != null) c.subsPct = pctStr(d.s7, c.subs);
    }

    // Accurate "views gained" from the backend (vidIQ-style) — once the channel's
    // total-view time-series has two points. Until then show "Coming soon" (not a
    // blank) when a backend is configured; the channelSnap cron builds it over ~a day.
    if (settings.vphBackend && channelId) {
      if (c.delta7 == null) c.viewsComingSoon = true;
      bg({ type: "channelGained", id: channelId }).then((r) => {
        if (location.pathname !== path) return;
        const st = r && r.ok && r.stat;
        if (st && st.basis === "measured" && st.gained != null) {
          c.viewsGained = st.gained; c.viewsGainedDays = st.days; c.viewsComingSoon = false;
        } else if (c.delta7 == null) {
          c.viewsComingSoon = true;
        }
        if (Inline) Inline.setChannelBanner(c);
      });
    }

    // Channel UI is now an inline full-width banner (not a floating box).
    lastData = { route: "channel", model: c };
    if (Inline) {
      Inline.setChannelBanner(c);
      Inline.setChannelExport({
        onExport: async (opts, setStatus) => {
          const res = await Exporter.run({
            target, max: 200, scope: "recent",
            includeTranscripts: opts.includeTranscripts !== false, transcriptCap: 200,
            cfg: latestMain && latestMain.cfg,
          }, setStatus);
          setStatus && setStatus(
            res.ok
              ? "✓ ZIP saved — " + res.count + " videos" + (res.transcripts ? " · " + res.transcripts + " transcripts" : "") + (res.limited ? " (grid only — add API key)" : "")
              : "Failed — " + (res.error || "try again")
          );
        },
      });
    }
  }

  /* ---------- render: search (keyword research) ---------- */
  async function runKeyword(shadow, q) {
    if (!q) return;
    lastSuggestQuery = q;
    const r = await bg({ type: "suggest", q });
    const list = (r && r.ok && r.suggestions) || [];
    UI.renderSuggestions(shadow, q, list, handlers());
  }
  function renderSearch() {
    const query = new URLSearchParams(location.search).get("search_query") || "";
    const container = floatContainer();
    const sig = `search|${query}`;
    // Skipping when unchanged also preserves anything the user typed/fetched.
    if (unchanged(container, sig)) return;
    const model = {
      query, wordCount: query.trim() ? query.trim().split(/\s+/).length : 0, charCount: query.length,
    };
    lastData = { route: "search", model };
    const shadow = getShadow(container);
    UI.renderSearch(shadow, model, handlers({ onKeyword: (q) => runKeyword(shadow, q) }));
    renderState = { container, sig };
    if (query && query !== lastSuggestQuery) runKeyword(shadow, query);
  }

  /* ---------- dispatch ---------- */
  function renderRoute() {
    if (!settings.enabled) { if (Inline) Inline.clear(); return destroyPanel(); }
    const route = getRoute();
    // Remove inline injections that don't belong to the current page type.
    if (Inline) {
      if (route !== "watch" && route !== "shorts") Inline.clearWatch();
      if (route !== "channel") Inline.clearChannel();
    }
    // Drive the thumbnail pills from here too (this render loop is known to run).
    if (Badges && (settings.badges || settings.subBadges)) {
      Badges.refresh({ badges: settings.badges, subBadges: settings.subBadges, hasApiKey: settings.hasApiKey, vphBackend: settings.vphBackend });
    }
    if ((route === "watch" || route === "shorts") && settings.showWatch) return renderWatch(route === "shorts");
    if (route === "channel" && settings.showChannel) return renderChannel();
    if (route === "search" && settings.showSearch) return renderSearch();
    destroyPanel();
  }
  function scheduleRender(delays) {
    if (renderTimer) clearTimeout(renderTimer);
    staggerTimers.forEach(clearTimeout);
    staggerTimers = [];
    renderTimer = setTimeout(renderRoute, 60);
    (delays || [300, 900, 1800, 3500]).forEach((ms) => staggerTimers.push(setTimeout(renderRoute, ms)));
  }

  /* ---------- listeners ---------- */
  window.addEventListener("message", (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    if (!e.data || e.data.source !== MAIN_SRC) return;
    latestMain = e.data;
    if (e.data.feedChannels) trackFeedChannels(e.data.feedChannels);
    scheduleRender([0]);
  });
  document.addEventListener("yt-navigate-finish", () => scheduleRender(), true);
  document.addEventListener("yt-page-data-updated", () => scheduleRender(), true);

  chrome.runtime.onMessage.addListener((msg, sender, send) => {
    if (msg && msg.type === "getCurrentData") {
      send({ ok: true, route: getRoute(), data: lastData });
      return true;
    }
  });

  function saveSettings(patch) {
    Object.assign(settings, patch);
    safe(() => chrome.storage.sync.set(patch));
  }

  function syncOverlays() {
    if (Badges) Badges.update({ badges: settings.badges, subBadges: settings.subBadges, hasApiKey: settings.hasApiKey, vphBackend: settings.vphBackend });
    if (Masthead) Masthead.update({ masthead: settings.masthead, myChannel: settings.myChannel, hasApiKey: settings.hasApiKey });
  }

  // Demand-driven backend coverage: read the user's subscriptions IN-SESSION (no
  // login needed — we're already in their logged-in YouTube session) and hand the
  // channel IDs to the backend so it proactively tracks their uploads' VPH. Home-feed
  // videos are already covered by the crowdsource /snapshot path in badges.js.
  // Throttled to once per 12h. Only public UC channel IDs leave the browser.
  // Home-feed channels: inject_main reads the home/feed page's channel IDs from
  // ytInitialData (MAIN world) and posts them; we register each new one with the
  // backend so its uploads are tracked too — not just the one video on screen.
  function trackFeedChannels(ids) {
    if (!settings.vphBackend || !Array.isArray(ids)) return;
    const fresh = ids.filter((c) => /^UC[\w-]{22}$/.test(c) && !feedChanSent.has(c)).slice(0, 60);
    if (!fresh.length) return;
    fresh.forEach((c) => feedChanSent.add(c));
    bg({ type: "trackChannels", channels: fresh });
  }

  function syncSubscriptions() {
    if (!settings.vphBackend) return;
    safe(() =>
      chrome.storage.local.get({ tiq_subsync: 0 }, async (s) => {
        if (Date.now() - ((s && s.tiq_subsync) || 0) < 12 * 3600 * 1000) return;
        try {
          const html = await (await fetch("https://www.youtube.com/feed/channels", { credentials: "include" })).text();
          const ids = [...new Set([...html.matchAll(/"(?:channelId|browseId)":"(UC[\w-]{22})"/g)].map((m) => m[1]))].slice(0, 400);
          if (ids.length) {
            bg({ type: "trackChannels", channels: ids });
            safe(() => chrome.storage.local.set({ tiq_subsync: Date.now() }));
          }
        } catch (e) {}
      })
    );
  }

  /* ---------- boot ---------- */
  safe(() =>
    chrome.storage.sync.get(
      {
        enabled: true, showWatch: true, showChannel: true, showSearch: true, collapsed: false, apiKey: "",
        badges: true, subBadges: true, masthead: false, myChannel: "", niche: "", audienceGeo: "us", vphBackend: "",
      },
      (s) => {
        if (s) {
          settings.enabled = s.enabled !== false;
          settings.showWatch = s.showWatch !== false;
          settings.showChannel = s.showChannel !== false;
          settings.showSearch = s.showSearch !== false;
          settings.collapsed = !!s.collapsed;
          settings.hasApiKey = !!s.apiKey; // store only whether a key exists
          settings.badges = s.badges !== false;
          settings.subBadges = s.subBadges !== false;
          settings.masthead = !!s.masthead;
          settings.myChannel = s.myChannel || "";
          settings.niche = s.niche || "";
          settings.audienceGeo = s.audienceGeo || "us";
          settings.vphBackend = s.vphBackend || "";
        }
        if (settings.enabled && Badges) Badges.init({ badges: settings.badges, subBadges: settings.subBadges, hasApiKey: settings.hasApiKey, vphBackend: settings.vphBackend });
        if (settings.enabled && Masthead) Masthead.init({ masthead: settings.masthead, myChannel: settings.myChannel, hasApiKey: settings.hasApiKey });
        if (settings.enabled && settings.vphBackend) syncSubscriptions();
        scheduleRender();
      }
    )
  );
  safe(() =>
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync") return;
      let touched = false;
      for (const k in changes) {
        if (k === "apiKey") {
          settings.hasApiKey = !!changes[k].newValue;
          videoApiCache = Object.create(null);
          videoApiAttempt = Object.create(null);
          channelVidsCache = Object.create(null);
        } else settings[k] = changes[k].newValue;
        touched = true;
      }
      if (touched) {
        if (!settings.enabled) { if (Badges) Badges.update({ badges: false, subBadges: false }); if (Masthead) Masthead.update({ masthead: false }); }
        else syncOverlays();
        scheduleRender([0]);
      }
    })
  );
  try { if (UI && UI.ensureFont) UI.ensureFont(); } catch (e) {} // bundle Inter on every page (banner/pills too)
  scheduleRender();
})();
