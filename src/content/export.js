/* TubeIQ — Channel Export ("AI-ready dossier"). globalThis.TIQExport.
   One click -> a single ZIP containing:
     - channel.md + logo + banner (name, handle, description, tags, stats)
     - all-videos-overview.png : ONE image of the whole catalogue (every thumbnail
       + title, top to bottom)
     - videos/NN - <title>/ : a folder per video with info.md (title, stats, tags,
       description) + thumbnail.jpg
     - scripts/NN - <title>.txt : the full transcript for each video that has one
   Uses the Data API when a key is set; falls back to scraping the loaded grid. */
(function (root) {
  "use strict";
  const Cards = root.TIQCards, F = root.TIQFormat, Transcript = root.TIQTranscript;
  const JSZip = root.JSZip;

  function bg(msg) {
    return new Promise((res) => { try { chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r); }); } catch (e) { res(null); } });
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function targetFromUrl() {
    const p = location.pathname;
    let m = p.match(/^\/(@[\w.-]+)/); if (m) return m[1];
    m = p.match(/^\/channel\/(UC[\w-]+)/); if (m) return m[1];
    return null;
  }

  function download(filename, content, mime) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime || "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  /* No-key fallback: scrape whatever video cards are currently loaded. */
  function scrapeGrid() {
    const seen = new Set();
    const videos = [];
    Cards.all().forEach((c) => {
      if (!c.videoId || seen.has(c.videoId)) return;
      seen.add(c.videoId);
      videos.push({ videoId: c.videoId, title: c.title, views: c.views, ageDays: c.ageDays, durationSec: c.durationSec, isShort: c.isShort });
    });
    const headerText = (document.querySelector("#page-header, ytd-c4-tabbed-header-renderer") || document.body).innerText || "";
    const sub = headerText.match(/([\d.,]+\s*[KMB]?)\s+subscribers?/i);
    const vids = headerText.match(/([\d.,]+\s*[KMB]?)\s+videos?/i);
    const nameEl = document.querySelector("#page-header h1, yt-dynamic-text-view-model h1, ytd-channel-name #text");
    return {
      channel: {
        title: nameEl ? nameEl.textContent.trim() : "", handle: targetFromUrl(),
        subs: sub ? F.parseHuman(sub[1]) : null, videoCount: vids ? F.parseHuman(vids[1]) : null, limited: true,
      },
      videos,
    };
  }

  /* ---------- helpers ---------- */
  const fence = (s) => String(s == null ? "" : s).replace(/```/g, "'''");
  const thumbUrl = (id) => "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg";
  function slug(s, n) { return (String(s == null ? "" : s).replace(/[^\w \-]+/g, "").replace(/\s+/g, " ").trim().replace(/ /g, "-").slice(0, n || 60)) || "untitled"; }
  function extOf(mime) { return mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : "jpg"; }

  /* Pull images (thumbnails / avatar / banner) as base64 via the SW (host_permissions
     let it read cross-origin bytes the content script can't). Returns url -> {b64,mime}. */
  async function fetchImages(urls) {
    const list = [...new Set(urls.filter(Boolean))];
    if (!list.length) return {};
    const r = await bg({ type: "fetchImages", urls: list });
    const map = {};
    if (r && r.ok) for (const im of r.images) if (im && im.ok) map[im.url] = im;
    return map;
  }
  function imgEl(b64, mime) {
    return new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = "data:" + mime + ";base64," + b64; });
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function wrapText(ctx, text, x, y, maxW, lh, maxLines) {
    const words = String(text == null ? "" : text).split(/\s+/);
    let line = "", ln = 0;
    for (let n = 0; n < words.length; n++) {
      const t = line ? line + " " + words[n] : words[n];
      if (ctx.measureText(t).width > maxW && line) {
        ln++;
        if (ln >= maxLines) { let l = line; while (l.length && ctx.measureText(l + "…").width > maxW) l = l.slice(0, -1); ctx.fillText(l + "…", x, y); return; }
        ctx.fillText(line, x, y); y += lh; line = words[n];
      } else line = t;
    }
    ctx.fillText(line, x, y);
  }

  /* ONE tall image of the entire catalogue: a dark thumbnail grid, top to bottom. */
  async function buildOverview(channel, videos, imgMap) {
    if (!videos.length) return null;
    const cols = videos.length <= 3 ? videos.length : videos.length <= 8 ? 3 : 4;
    const pad = 26, gap = 18, cellW = 320, thumbH = Math.round(cellW * 9 / 16), textH = 66, headH = 92;
    const cellH = thumbH + textH, rows = Math.ceil(videos.length / cols);
    const W = pad * 2 + cols * cellW + (cols - 1) * gap;
    const H = headH + rows * cellH + (rows - 1) * gap + pad;
    const cv = document.createElement("canvas"); cv.width = W; cv.height = Math.min(H, 32000);
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "#0f0f0f"; ctx.fillRect(0, 0, W, cv.height);
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#fff"; ctx.font = "600 28px Arial,Helvetica,sans-serif";
    ctx.fillText(channel.title || channel.handle || "Channel", pad, 48);
    ctx.fillStyle = "#9aa0a6"; ctx.font = "400 16px Arial,Helvetica,sans-serif";
    const sub = [channel.handle, videos.length + " videos", channel.subs != null ? F.abbrev(channel.subs) + " subscribers" : null].filter(Boolean).join("   ·   ");
    ctx.fillText(sub, pad, 76);
    for (let i = 0; i < videos.length; i++) {
      const v = videos[i], r = Math.floor(i / cols), c = i % cols;
      const x = pad + c * (cellW + gap), y = headH + r * (cellH + gap);
      ctx.fillStyle = "#222"; roundRect(ctx, x, y, cellW, thumbH, 10); ctx.fill();
      const im = imgMap[thumbUrl(v.videoId)] ? await imgEl(imgMap[thumbUrl(v.videoId)].b64, imgMap[thumbUrl(v.videoId)].mime) : null;
      if (im) {
        const sH = Math.round(im.width * 9 / 16), sY = Math.max(0, Math.round((im.height - sH) / 2)); // crop hqdefault's 4:3 letterbox to 16:9
        ctx.save(); roundRect(ctx, x, y, cellW, thumbH, 10); ctx.clip();
        ctx.drawImage(im, 0, sY, im.width, sH, x, y, cellW, thumbH); ctx.restore();
      }
      if (v.durationSec != null) {
        const d = F.duration(v.durationSec); ctx.font = "600 12px Arial"; const dw = ctx.measureText(d).width + 12;
        ctx.fillStyle = "rgba(0,0,0,.8)"; roundRect(ctx, x + cellW - dw - 6, y + thumbH - 24, dw, 18, 4); ctx.fill();
        ctx.fillStyle = "#fff"; ctx.fillText(d, x + cellW - dw, y + thumbH - 11);
      }
      ctx.fillStyle = "rgba(0,0,0,.8)"; roundRect(ctx, x + 6, y + thumbH - 24, 32, 18, 4); ctx.fill();
      ctx.fillStyle = "#fff"; ctx.font = "600 12px Arial"; ctx.fillText("#" + (i + 1), x + 11, y + thumbH - 11);
      ctx.fillStyle = "#f1f1f1"; ctx.font = "500 14px Arial,Helvetica,sans-serif";
      wrapText(ctx, v.title || v.videoId, x, y + thumbH + 22, cellW, 19, 2);
      ctx.fillStyle = "#9aa0a6"; ctx.font = "400 12.5px Arial,Helvetica,sans-serif";
      const stat = [v.views != null ? F.abbrev(v.views) + " views" : null, v.publishedAt ? v.publishedAt.slice(0, 10) : (v.ageDays != null ? Math.round(v.ageDays) + "d ago" : null)].filter(Boolean).join("   ·   ");
      ctx.fillText(stat, x, y + thumbH + 56);
    }
    return await new Promise((res) => cv.toBlob(res, "image/png"));
  }

  /* ---------- markdown ---------- */
  function channelMd(c) {
    const L = ["# " + (c.title || c.handle || "Channel"), ""];
    const row = (k, v) => { if (v != null && v !== "") L.push("- **" + k + "**: " + v); };
    row("Name", c.title); row("Handle", c.handle); row("Channel ID", c.channelId);
    row("URL", c.handle ? "https://www.youtube.com/" + c.handle : (c.channelId ? "https://www.youtube.com/channel/" + c.channelId : null));
    row("Subscribers", c.subs != null ? F.comma(c.subs) : null);
    row("Total views", c.totalViews != null ? F.comma(c.totalViews) : null);
    row("Video count", c.videoCount != null ? F.comma(c.videoCount) : null);
    row("Country", c.country); row("Joined", c.publishedAt ? c.publishedAt.slice(0, 10) : null);
    if (c.keywords) { L.push(""); L.push("**Tags / keywords:** " + c.keywords); }
    if (c.description) { L.push(""); L.push("## Description"); L.push(""); L.push(fence(c.description)); }
    if (c.limited) { L.push(""); L.push("> ⚠️ Limited export — no YouTube Data API key set, so only the loaded video grid is included (no descriptions, tags, total views, or channel art). Add a key in TubeIQ settings for the full catalogue."); }
    return L.join("\n");
  }
  function videoMd(v, n, scriptFile) {
    const L = ["# " + n + ". " + (v.title || v.videoId), ""];
    L.push("- **URL**: https://www.youtube.com/watch?v=" + v.videoId);
    if (v.publishedAt) L.push("- **Published**: " + v.publishedAt.slice(0, 10));
    else if (v.ageDays != null) L.push("- **Age**: ~" + Math.round(v.ageDays) + " days");
    if (v.durationSec != null) L.push("- **Length**: " + F.duration(v.durationSec) + (v.isShort ? " (Short)" : ""));
    const stats = [];
    if (v.views != null) stats.push(F.comma(v.views) + " views");
    if (v.likes != null) stats.push(F.comma(v.likes) + " likes");
    if (v.comments != null) stats.push(F.comma(v.comments) + " comments");
    if (stats.length) L.push("- **Stats**: " + stats.join(" · "));
    L.push("- **Thumbnail**: thumbnail.jpg  ·  " + thumbUrl(v.videoId));
    if (v.tags && v.tags.length) { L.push(""); L.push("**Tags:** " + v.tags.join(", ")); }
    if (v.description) { L.push(""); L.push("## Description"); L.push(""); L.push(fence(v.description)); }
    if (v.transcript && scriptFile) { L.push(""); L.push("- **Transcript**: `scripts/" + scriptFile + "`"); }
    else { L.push(""); L.push("_(transcript not available for this video)_"); }
    return L.join("\n");
  }
  function readmeMd(c, videos, got) {
    return [
      "# TubeIQ AI Export — " + (c.title || c.handle || "Channel"),
      "",
      "A complete, AI-ready dossier of **" + (c.title || c.handle || "this channel") + "**" + (c.handle ? " (" + c.handle + ")" : "") + ", generated by TubeIQ.",
      "",
      "## What's inside",
      "- `channel.md` — name, handle, description, tags, subscriber & view counts.",
      (c.limited ? "" : "- `channel-logo.*`, `channel-banner.*` — the channel's avatar and banner art."),
      "- `all-videos-overview.png` — ONE image of the entire catalogue: every thumbnail + title, top to bottom.",
      "- `data.json` — the full export as machine-readable JSON.",
      "- `videos/NN - <title>/` — one folder per video: `info.md` (title, URL, stats, tags, description) + `thumbnail.jpg`.",
      "- `scripts/NN - <title>.txt` — the full transcript for each video that has one.",
      "",
      "## How to use",
      "Hand this ZIP (or its files) to Claude or ChatGPT and ask it to analyse the channel's",
      "strategy — its hooks, titling, thumbnails, topics, and what makes the top videos work.",
      "",
      "**" + videos.length + " videos** · **" + got + " transcripts** captured · generated by TubeIQ.",
    ].filter((l) => l !== "").join("\n");
  }

  /* opts: { target, max, scope:'recent'|'top', includeTranscripts, transcriptCap, cfg } */
  async function run(opts, onProgress) {
    opts = opts || {};
    const target = opts.target || targetFromUrl();
    const progress = (m) => onProgress && onProgress(m);
    if (!target) return { ok: false, error: "Open a channel page first." };
    if (!JSZip) return { ok: false, error: "ZIP library failed to load." };

    progress("Gathering channel…");
    let data;
    const full = await bg({ type: "ytChannelFull", target, max: opts.max || 200 });
    if (full && full.ok) data = { channel: full.channel, videos: full.videos };
    else data = scrapeGrid();
    const c = data.channel;
    let videos = data.videos || [];
    if (opts.scope === "top") videos = videos.slice().sort((a, b) => (b.views || 0) - (a.views || 0));
    if (opts.max) videos = videos.slice(0, opts.max);
    data.videos = videos;
    if (!videos.length) return { ok: false, error: "No videos found on this channel." };

    // Transcripts: YouTube walls every bulk transcript API (timedtext PO-token,
    // /player UNPLAYABLE, get_transcript FAILED_PRECONDITION). The only reliable path
    // is to let YouTube RENDER each one, so the SW scrapes the top-N most-viewed videos
    // via background helper tabs (open watch page → read panel → close tab).
    let transcriptsGot = 0;
    if (opts.includeTranscripts && videos.length) {
      const n = Math.min(opts.transcriptTop || 10, videos.length);
      const ids = videos.slice().sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, n).map((v) => v.videoId);
      progress("Transcripts: opening top " + n + " videos… (~1–2 min)");
      const r = await bg({ type: "scrapeTranscripts", ids: ids });
      const map = (r && r.ok && r.transcripts) || {};
      videos.forEach((v) => { if (map[v.videoId]) { v.transcript = map[v.videoId]; transcriptsGot++; } });
    }

    // Images: thumbnails + channel art, as base64 (for the ZIP + the overview render).
    progress("Downloading thumbnails & art…");
    const imgMap = await fetchImages([...videos.map((v) => thumbUrl(v.videoId)), c.avatar, c.banner]);

    progress("Rendering videos overview…");
    let overview = null;
    try { overview = await buildOverview(c, videos, imgMap); } catch (e) {}

    progress("Packaging ZIP…");
    const zip = new JSZip();
    zip.file("README.md", readmeMd(c, videos, transcriptsGot));
    zip.file("channel.md", channelMd(c));
    zip.file("data.json", JSON.stringify(data, null, 2));
    if (overview) zip.file("all-videos-overview.png", overview);
    if (c.avatar && imgMap[c.avatar]) zip.file("channel-logo." + extOf(imgMap[c.avatar].mime), imgMap[c.avatar].b64, { base64: true });
    if (c.banner && imgMap[c.banner]) zip.file("channel-banner." + extOf(imgMap[c.banner].mime), imgMap[c.banner].b64, { base64: true });
    const vf = zip.folder("videos");
    const sf = zip.folder("scripts"); // all transcripts collected here, one .txt per video
    videos.forEach((v, i) => {
      const base = String(i + 1).padStart(2, "0") + " - " + slug(v.title || v.videoId, 50);
      const dir = vf.folder(base);
      dir.file("info.md", videoMd(v, i + 1, v.transcript ? base + ".txt" : null));
      const im = imgMap[thumbUrl(v.videoId)];
      if (im) dir.file("thumbnail." + extOf(im.mime), im.b64, { base64: true });
      if (v.transcript) sf.file(base + ".txt", v.transcript);
    });

    progress("Compressing…");
    const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
    const stamp = new Date().toISOString().slice(0, 10);
    download("tubeiq-" + slug((c.handle || c.title || "channel").replace(/^@/, ""), 40) + "-" + stamp + ".zip", blob);
    return { ok: true, count: videos.length, transcripts: transcriptsGot, limited: !!c.limited };
  }

  root.TIQExport = { run, targetFromUrl };
})(typeof globalThis !== "undefined" ? globalThis : window);
