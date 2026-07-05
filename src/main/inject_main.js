/* TubeIQ — MAIN-world injector.
   Runs in the page's JS context so it can read YouTube's internal globals
   (ytInitialPlayerResponse / ytInitialData), which an isolated content script
   cannot. Posts a sanitized payload to the isolated script via window.postMessage.
   Re-fires on SPA navigation and a few delayed retries (data populates late). */
(function () {
  "use strict";
  const SRC = "tubeiq-main";

  // AI-export transcript scrape: hook fetch BEFORE YouTube captures its reference, so
  // YouTube's OWN get_transcript call (which works where raw calls fail) flows through
  // us. We post the response to the isolated content script — far faster + more reliable
  // than waiting for the DOM to render hundreds of segments in a throttled background tab.
  if ((location.search + location.hash).indexOf("tiqxscrape") >= 0) {
    try {
      const of = window.fetch;
      window.fetch = function (input) {
        const u = typeof input === "string" ? input : (input && input.url) || "";
        const pr = of.apply(this, arguments);
        if (u.indexOf("get_transcript") >= 0) {
          pr.then((r) => r.clone().text()).then((b) => { try { window.postMessage({ source: "tubeiq-xscript", body: b }, location.origin); } catch (e) {} }).catch(() => {});
        }
        return pr;
      };
      const XO = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
      if (XO && XO.open && XO.send) {
        const oo = XO.open, oss = XO.send;
        XO.open = function (m, u) { this.__tiqU = u; return oo.apply(this, arguments); };
        XO.send = function () {
          if (this.__tiqU && String(this.__tiqU).indexOf("get_transcript") >= 0) {
            this.addEventListener("load", function () { try { window.postMessage({ source: "tubeiq-xscript", body: this.responseText }, location.origin); } catch (e) {} });
          }
          return oss.apply(this, arguments);
        };
      }
    } catch (e) {}
  }

  function toInt(v) {
    if (v == null) return null;
    const n = parseInt(String(v).replace(/[^\d-]/g, ""), 10);
    return isNaN(n) ? null : n;
  }

  /* Walk an object tree (depth-limited) looking for a "N likes" / "along with N
     other people" string — YouTube stores the exact like count in the like
     button's accessibility label. Returns the first number found. */
  function deepFindLikes(obj, depth) {
    depth = depth || 0;
    if (!obj || depth > 9) return null;
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        const r = deepFindLikes(obj[i], depth + 1);
        if (r != null) return r;
      }
      return null;
    }
    if (typeof obj === "object") {
      for (const k in obj) {
        const v = obj[k];
        if (typeof v === "string") {
          const m =
            v.match(/along with ([\d.,]+) other/i) ||
            v.match(/^([\d.,]+) likes?$/i);
          if (m) {
            const n = toInt(m[1]);
            if (n != null && n > 0) return n;
          }
        } else if (v && typeof v === "object") {
          const r = deepFindLikes(v, depth + 1);
          if (r != null) return r;
        }
      }
    }
    return null;
  }

  // window.ytInitialPlayerResponse goes STALE after SPA navigation (it keeps the
  // FIRST video's data — wrong viewCount/publishDate/captions → wrong VPH/revenue).
  // The player element's getPlayerResponse() always reflects the CURRENT video.
  function freshPlayerResponse() {
    try {
      const p = document.getElementById("movie_player");
      if (p && typeof p.getPlayerResponse === "function") {
        const r = p.getPlayerResponse();
        if (r && r.videoDetails) return r;
      }
    } catch (e) {}
    return window.ytInitialPlayerResponse;
  }

  function collectWatch() {
    const pr = freshPlayerResponse();
    if (!pr || !pr.videoDetails) return null;
    const vd = pr.videoDetails;
    const out = {
      videoId: vd.videoId,
      title: vd.title,
      author: vd.author,
      channelId: vd.channelId,
      lengthSeconds: toInt(vd.lengthSeconds),
      viewCount: toInt(vd.viewCount),
      keywords: Array.isArray(vd.keywords) ? vd.keywords : [],
      description: vd.shortDescription || "",
      isLive: !!vd.isLiveContent,
    };
    const mf = pr.microformat && pr.microformat.playerMicroformatRenderer;
    if (mf) {
      out.publishDate = mf.publishDate || null;
      out.uploadDate = mf.uploadDate || null;
      out.category = mf.category || null;
      out.isFamilySafe = mf.isFamilySafe;
      out.availableCountries = (mf.availableCountries || []).length || null;
      out.isUnlisted = !!mf.isUnlisted;
    }
    // Caption tracks (for transcript fetch) — keep only what we need.
    try {
      const tracks =
        pr.captions &&
        pr.captions.playerCaptionsTracklistRenderer &&
        pr.captions.playerCaptionsTracklistRenderer.captionTracks;
      if (Array.isArray(tracks)) {
        out.captionTracks = tracks.map((t) => ({
          baseUrl: t.baseUrl,
          lang: t.languageCode,
          kind: t.kind || "",
          name: (t.name && (t.name.simpleText || (t.name.runs && t.name.runs[0] && t.name.runs[0].text))) || "",
        }));
      }
    } catch (e) {}
    // Monetization hint: ads present in the player response (weak signal — YouTube
    // can run ads on non-monetized videos too, so we only treat it as supporting).
    out.adsSeen = !!(
      (pr.adPlacements && pr.adPlacements.length) ||
      (pr.playerAds && pr.playerAds.length) ||
      pr.adSlots
    );
    return out;
  }

  // InnerTube config from ytcfg — lets the isolated content script POST
  // youtubei/v1/player same-origin (with the session's visitorData) to fetch
  // caption tracks for ANY video during a bulk channel export.
  function collectCfg() {
    try {
      const g = window.ytcfg;
      if (!g || typeof g.get !== "function") return null;
      const ctx = g.get("INNERTUBE_CONTEXT");
      return {
        apiKey: g.get("INNERTUBE_API_KEY") || null,
        context: ctx || null,
        visitorData: g.get("VISITOR_DATA") || (ctx && ctx.client && ctx.client.visitorData) || null,
      };
    } catch (e) { return null; }
  }

  function collectChannel() {
    const yid = window.ytInitialData;
    const md = yid && yid.metadata && yid.metadata.channelMetadataRenderer;
    if (!md) return null;
    return {
      channelId: md.externalId || null,
      title: md.title || null,
      isFamilySafe: md.isFamilySafe,
    };
  }

  // Home (/) and /feed/* pages: channel IDs that own the feed's videos (plus the
  // sidebar's subscribed channels). Read from ytInitialData — only the MAIN world can.
  // Lets the backend track every channel the user actually sees, not just opened videos.
  function collectFeedChannels() {
    try {
      if (!/^\/($|feed)/.test(location.pathname)) return null;
      if (!window.ytInitialData) return null;
      const s = JSON.stringify(window.ytInitialData);
      const ids = [...new Set([...s.matchAll(/"browseId":"(UC[\w-]{22})"/g)].map((m) => m[1]))].slice(0, 60);
      return ids.length ? ids : null;
    } catch (e) { return null; }
  }

  function send() {
    let watch = null;
    let channel = null;
    let likes = null;
    let cfg = null;
    let feedChannels = null;
    try {
      watch = collectWatch();
    } catch (e) {}
    try {
      if (watch) likes = deepFindLikes(window.ytInitialData);
    } catch (e) {}
    try {
      channel = collectChannel();
    } catch (e) {}
    try {
      cfg = collectCfg();
    } catch (e) {}
    try {
      feedChannels = collectFeedChannels();
    } catch (e) {}
    try {
      window.postMessage(
        { source: SRC, href: location.href, watch: watch, channel: channel, likes: likes, cfg: cfg, feedChannels: feedChannels },
        location.origin
      );
    } catch (e) {}
  }

  let timer = null;
  function schedule() {
    // Coalesce bursts, then a few staggered passes to catch late data.
    if (timer) clearTimeout(timer);
    [0, 400, 1200, 2500, 4500].forEach((ms) => setTimeout(send, ms));
  }

  // SPA navigation + data refresh events YouTube dispatches on document.
  document.addEventListener("yt-navigate-finish", schedule, true);
  document.addEventListener("yt-page-data-updated", schedule, true);
  window.addEventListener("load", schedule);
  schedule();
})();
