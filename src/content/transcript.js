/* TubeIQ — in-session transcript fetcher (globalThis.TIQTranscript).

   Runs in the content script so every request is SAME-ORIGIN on youtube.com:
   it inherits the user's cookies, visitorData, and the PO (proof-of-origin)
   token the page's player already minted. This is the decisive fix — the old
   path fetched from the service worker (a cold request) which YouTube answers
   with an empty 200 on PO-token-gated (&exp=xpe) caption tracks.

   Strategy (best-effort, ~90% of caption-bearing videos):
     1. timedtext: a caption track baseUrl + &fmt=json3 (in-page tracks for the
        current video, else a fresh same-origin youtubei/v1/player call).
     2. fallback: youtubei/v1/get_transcript (the API behind "Show transcript"),
        which sidesteps timedtext/PO-token entirely. */
(function (root) {
  "use strict";
  // Same-origin host (www. or m.youtube.com) so credentials + session are inherited.
  const YT = (typeof location !== "undefined" && /(^|\.)youtube\.com$/.test(location.hostname) && location.origin) || "https://www.youtube.com";
  const DEFAULT_CTX = { client: { clientName: "WEB", clientVersion: "2.20240101.00.00", hl: "en", gl: "US" } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // --- DOM scrape of YouTube's own "Show transcript" panel (current video only) ---
  // Most reliable path: YouTube renders the transcript itself (handling auth / PO
  // token), and we just read the segments. Works whenever the user can see it.
  function readSegments() {
    const segs = [...document.querySelectorAll("ytd-transcript-segment-renderer")];
    const txt = segs.map((s) => {
      const c = s.querySelector(".segment-text, yt-formatted-string.segment-text");
      return ((c ? c.textContent : s.textContent) || "").replace(/\s+/g, " ").trim();
    }).filter(Boolean);
    return txt.join(" ");
  }
  function openTranscriptPanel() {
    const exp = document.querySelector("#description #expand, ytd-text-inline-expander #expand, tp-yt-paper-button#expand");
    if (exp) exp.click();
    const btn = [...document.querySelectorAll("button,[role=button],ytd-button-renderer,yt-button-shape")].find((b) =>
      /transcript/i.test((b.getAttribute && b.getAttribute("aria-label")) || "") ||
      /show transcript/i.test(b.textContent || ""));
    // Click the innermost real <button> — clicking the ytd-button-renderer / yt-button-shape
    // WRAPPER doesn't fire YouTube's handler, so the panel never opened (empty transcripts).
    if (btn) { (btn.querySelector("button, a, tp-yt-paper-button") || btn).click(); return true; }
    return false;
  }
  async function domScrape(timeoutMs) {
    let text = readSegments();
    if (text) return { ok: true, text };
    if (!openTranscriptPanel()) return { ok: false, reason: "no-panel" };
    const start = Date.now();
    while (Date.now() - start < (timeoutMs || 8000)) {
      await sleep(400);
      text = readSegments();
      if (text) return { ok: true, text };
    }
    return { ok: false, reason: "no-panel" };
  }

  function parseJson3(json) {
    if (!json || !Array.isArray(json.events)) return "";
    const out = [];
    for (const ev of json.events) {
      if (!ev.segs) continue; // timing/style markers have no segs
      const t = ev.segs.map((s) => s.utf8 || "").join("").replace(/\s+/g, " ").trim();
      if (t) out.push(t);
    }
    return out.join(" ");
  }
  function pickTrack(tracks) {
    if (!tracks || !tracks.length) return null;
    const lang = (t) => t.lang || t.languageCode || "";
    const kind = (t) => t.kind || "";
    return (
      tracks.find((t) => /^en/.test(lang(t)) && kind(t) !== "asr") ||
      tracks.find((t) => /^en/.test(lang(t))) ||
      tracks.find((t) => kind(t) !== "asr") ||
      tracks[0]
    );
  }
  function ctxKey(cfg) {
    return { ctx: (cfg && cfg.context) || DEFAULT_CTX, key: (cfg && cfg.apiKey) || null };
  }
  async function postYt(path, cfg, extraBody) {
    const { ctx, key } = ctxKey(cfg);
    const r = await fetch(YT + path + "?prettyPrint=false" + (key ? "&key=" + key : ""), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ context: ctx }, extraBody)),
    });
    if (!r.ok) return r.status === 429 ? { __rate: true } : null; // surface throttling, don't parse error bodies
    return r.json();
  }

  // Same-origin GET of a caption track baseUrl as json3.
  async function fromBaseUrl(baseUrl) {
    if (!baseUrl) return { ok: false, reason: "none" };
    const url = baseUrl.replace(/&fmt=\w+/g, "") + "&fmt=json3";
    try {
      const r = await fetch(url, { credentials: "include" });
      if (!r.ok) return { ok: false, reason: r.status === 429 ? "rate" : "http" };
      const txt = await r.text();
      if (!txt) return { ok: false, reason: "restricted" }; // empty 200 = PO-token wall
      const text = parseJson3(JSON.parse(txt));
      return text ? { ok: true, text } : { ok: false, reason: "empty" };
    } catch (e) { return { ok: false, reason: "err" }; }
  }

  // Fresh player response (same-origin) → caption tracks for an arbitrary video.
  async function playerTracks(videoId, cfg) {
    try {
      const j = await postYt("/youtubei/v1/player", cfg, { videoId });
      if (j && j.__rate) return "rate";
      const ct =
        j && j.captions && j.captions.playerCaptionsTracklistRenderer &&
        j.captions.playerCaptionsTracklistRenderer.captionTracks;
      return Array.isArray(ct) ? ct : null;
    } catch (e) { return null; }
  }

  // --- fallback: youtubei/v1/get_transcript (the "Show transcript" API) ---
  function deepFind(obj, key, depth) {
    depth = depth || 0;
    if (!obj || depth > 12 || typeof obj !== "object") return null;
    if (obj[key] != null) return obj[key];
    for (const k in obj) {
      const v = obj[k];
      if (v && typeof v === "object") { const r = deepFind(v, key, depth + 1); if (r != null) return r; }
    }
    return null;
  }
  function collectSegments(obj, out, depth) {
    depth = depth || 0;
    if (!obj || depth > 14 || typeof obj !== "object") return;
    const seg = obj.transcriptSegmentRenderer;
    if (seg && seg.snippet) {
      const runs = (seg.snippet.runs || []).map((r) => r.text || "").join("");
      const t = (runs || seg.snippet.simpleText || "").replace(/\s+/g, " ").trim();
      if (t) out.push(t);
      return;
    }
    if (Array.isArray(obj)) { for (const it of obj) collectSegments(it, out, depth + 1); return; }
    for (const k in obj) { const v = obj[k]; if (v && typeof v === "object") collectSegments(v, out, depth + 1); }
  }
  async function getTranscriptPanel(videoId, cfg) {
    try {
      const nj = await postYt("/youtubei/v1/next", cfg, { videoId });
      if (nj && nj.__rate) return { ok: false, reason: "rate" };
      const ep = deepFind(nj, "getTranscriptEndpoint");
      const params = ep && ep.params;
      if (!params) return { ok: false, reason: "no-panel" };
      const tj = await postYt("/youtubei/v1/get_transcript", cfg, { params });
      if (tj && tj.__rate) return { ok: false, reason: "rate" };
      const segs = [];
      collectSegments(tj, segs);
      const text = segs.join(" ").replace(/\s+/g, " ").trim();
      return text ? { ok: true, text } : { ok: false, reason: "empty" };
    } catch (e) { return { ok: false, reason: "err" }; }
  }

  /* Get a video's transcript. opts: { captionTracks (in-page, for current video), cfg }.
     Returns { ok:true, text } or { ok:false, reason }. */
  async function get(videoId, opts) {
    opts = opts || {};
    let lastFail = null; // keep the most informative failure (e.g. 'restricted')
    // DOM scrape FIRST for the on-screen video — the reliable path (YouTube renders
    // the transcript itself, handling auth/PO). The API methods below are PO-walled
    // and only kept as a backup / for bulk export.
    if (opts.allowDom) {
      const d = await domScrape(opts.domTimeoutMs);
      if (d.ok) return d;
      lastFail = d;
    }
    // in-page caption track (fast when not PO-walled)
    if (opts.captionTracks && opts.captionTracks.length) {
      const r = await fromBaseUrl((pickTrack(opts.captionTracks) || {}).baseUrl);
      if (r.ok) return r;
      if (r.reason === "rate") return r;
      lastFail = lastFail || r;
    }
    // 1b. fresh player response (bulk / other videos)
    const tracks = await playerTracks(videoId, opts.cfg);
    if (tracks === "rate") return { ok: false, reason: "rate" };
    if (tracks && tracks.length) {
      const r = await fromBaseUrl((pickTrack(tracks) || {}).baseUrl);
      if (r.ok) return r;
      if (r.reason === "rate") return r;
      lastFail = lastFail || r;
    }
    // 2. get_transcript panel fallback (sidesteps the timedtext PO-token wall)
    const fb = await getTranscriptPanel(videoId, opts.cfg);
    if (fb.ok || fb.reason === "rate") return fb;
    return lastFail || fb || { ok: false, reason: "none" };
  }

  // Parse YouTube's OWN get_transcript response (captured by inject_main on scrape
   // pages) — far faster + more reliable than waiting for the DOM to render segments.
  function parseGetTranscript(text) {
    try { const j = JSON.parse(text); const segs = []; collectSegments(j, segs); return segs.join(" ").replace(/\s+/g, " ").trim(); }
    catch (e) { return ""; }
  }

  root.TIQTranscript = { get, fromBaseUrl, openTranscriptPanel, readSegments, parseGetTranscript };
})(typeof globalThis !== "undefined" ? globalThis : window);
