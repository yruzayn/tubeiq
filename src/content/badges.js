/* TubeIQ — per-video pills under the title (VPH + outlier multiplier + optional
   sub count), vidIQ-style. globalThis.TIQBadges. A debounced MutationObserver
   discovers cards; each new card is recorded (to build the per-channel baseline)
   then painted via requestIdleCallback. Outlier baseline accumulates from on-page
   view counts (per channel, per format). */
(function (root) {
  "use strict";
  const Cards = root.TIQCards, Outlier = root.TIQOutlier, F = root.TIQFormat;

  let settings = { badges: true, subBadges: false, hasApiKey: false, vphBackend: "" };
  let started = false, mo = null, scanTimer = null;
  // Measured recent VPH from the optional self-hosted backend (videoId -> {vph,basis,win}).
  const vphMem = new Map();
  const vphSnapSeen = new Set(); // videoIds already crowdsourced this session
  const vphPending = new Map();  // videoId -> views, awaiting the next batched snapshot
  let vphTimer = null;
  const channelViews = new Map(); // "channelKey|format" -> { ids:Set, views:[] }
  const subCache = new Map(); // channelKey -> subs|null
  const subPending = new Set();
  const visibleByChannel = new Map(); // channelKey -> Set(card el)
  const pendingOutlier = new Map(); // "channelKey|format" -> Set(el) painted before baseline was ready
  let subFlushTimer = null;

  const ric = (fn) => (root.requestIdleCallback ? root.requestIdleCallback(fn, { timeout: 500 }) : setTimeout(fn, 0));

  function bg(msg) {
    return new Promise((res) => { try { chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r); }); } catch (e) { res(null); } });
  }

  // Queue a card's view count for crowdsourced snapshotting + schedule a batched sync.
  function queueVph(card) {
    if (!settings.vphBackend || !card.videoId) return;
    if (card.views != null && !vphSnapSeen.has(card.videoId)) vphPending.set(card.videoId, card.views);
    if (!vphTimer) vphTimer = setTimeout(syncVph, 700);
  }
  async function syncVph() {
    vphTimer = null;
    if (!settings.vphBackend) return;
    const items = [...vphPending.entries()].map(([v, n]) => ({ v, n }));
    vphPending.clear();
    items.forEach((it) => vphSnapSeen.add(it.v));
    // Ask for measured VPH on every visible video we don't yet have a measured value for.
    const want = [...new Set([...document.querySelectorAll("[data-tiq-vid]")].map((el) => el.dataset.tiqVid))]
      .filter((v) => v && !(vphMem.get(v) || {}).vph)
      .slice(0, 80);
    if (!items.length && !want.length) return;
    const r = await bg({ type: "vphSync", items, ids: want });
    if (!r || !r.ok || !r.vph) return;
    const updated = [];
    for (const v in r.vph) {
      const d = r.vph[v];
      if (!d) continue;
      vphMem.set(v, d);
      if (d.basis === "measured" && d.vph != null) updated.push(v);
    }
    const esc = (v) => (root.CSS && CSS.escape ? CSS.escape(v) : v);
    updated.forEach((v) =>
      document.querySelectorAll('[data-tiq-vid="' + esc(v) + '"]').forEach((el) => {
        const c = Cards.parse(el);
        if (c) ric(() => paint(c));
      })
    );
  }

  function channelKeyFor(card) {
    const k = Cards.channelKey(card.channelHref);
    if (k) return k;
    // Channel-page grids don't link each card to the channel — key by the page's channel.
    const m = location.pathname.match(/^\/(@[\w.-]+|channel\/UC[\w-]+|c\/[\w.-]+|user\/[\w.-]+)/);
    return m ? m[1] : "page";
  }
  function fmtKey(card) { return channelKeyFor(card) + (card.isShort ? "|s" : "|l"); }

  function record(card) {
    if (card.views == null) return;
    const k = fmtKey(card);
    let m = channelViews.get(k);
    if (!m) { m = new Map(); channelViews.set(k, m); }
    if (!m.has(card.videoId)) {
      m.set(card.videoId, card.views);
      // baseline usable once there are >=5 OTHER samples -> repaint pending cards
      if (m.size >= 6 && pendingOutlier.has(k)) flushPending(k);
    }
  }
  function flushPending(k) {
    const set = pendingOutlier.get(k);
    if (!set) return;
    pendingOutlier.delete(k);
    set.forEach((el) => { if (document.contains(el)) { const c = Cards.parse(el); if (c) ric(() => paint(c)); } });
  }
  function baselineFor(card) {
    const m = channelViews.get(fmtKey(card));
    if (!m) return null;
    const vals = [];
    m.forEach((v, id) => { if (id !== card.videoId) vals.push(v); }); // exclude the scored video itself
    if (vals.length < 5) return null;
    return Outlier.median(vals);
  }

  // A pill row injected UNDER the video title's metadata (vidIQ-style), not on the thumb.
  function ensurePillRow(card) {
    let row = card.el.querySelector(".tiq-pills");
    if (row) return row;
    const meta =
      card.el.querySelector("#metadata-line") ||
      card.el.querySelector("yt-content-metadata-view-model") ||
      card.el.querySelector(".ytLockupMetadataViewModelMetadata") ||
      card.el.querySelector(".yt-content-metadata-view-model-wiz") ||
      card.el.querySelector("#metadata") ||
      card.el.querySelector("ytd-video-meta-block") ||
      card.el.querySelector("a.ytLockupMetadataViewModelTitle") ||
      card.el.querySelector("#meta") ||
      card.el.querySelector("#video-title") ||
      card.el.querySelector("h3");
    if (!meta) return null;
    row = document.createElement("div");
    row.className = "tiq-pills";
    row.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:5px;";
    meta.insertAdjacentElement("afterend", row);
    return row;
  }
  function pill(text, color, title) {
    const d = document.createElement("span");
    d.textContent = text;
    if (title) d.title = title;
    d.style.cssText =
      "display:inline-flex;align-items:center;padding:3px 8px;border-radius:6px;" +
      "font:700 11.5px/1.35 Inter,system-ui,sans-serif;letter-spacing:.2px;" +
      (color
        ? "color:#fff;background:" + color + ";box-shadow:0 1px 6px " + color + "66;"
        : "color:#fff;background:rgba(255,255,255,.07);");
    return d;
  }

  function paint(card) {
    if (!card || !document.contains(card.el)) return;
    const row = ensurePillRow(card);
    if (!row) return;
    row.innerHTML = "";

    // VPH — prefer MEASURED recent velocity from the backend (like vidIQ); fall
    // back to the lifetime average (views ÷ age) when no measured point exists yet.
    if (settings.badges) {
      const meas = settings.vphBackend ? vphMem.get(card.videoId) : null;
      const lifetime = card.views != null && card.ageDays ? card.views / (card.ageDays * 24) : null;
      // Sanity guard: the gain over the window (vph × win) can't exceed the video's
      // total views — if it does, the backend had a bad snapshot, so fall back to lifetime.
      const measSane = meas && meas.basis === "measured" && meas.vph > 0 &&
        (card.views == null || meas.vph * (meas.win || 5) <= card.views * 1.05);
      if (measSane) {
        // Real current velocity (the video is actively gaining views).
        row.appendChild(pill(F.abbrev(meas.vph) + " VPH", null, "views/hour — measured live velocity (last " + meas.win + "h)"));
      } else if (lifetime != null) {
        // Still building (no 2nd snapshot yet) OR measured velocity is ~0 → show the
        // average-since-upload instead of a bare "0 VPH".
        row.appendChild(pill(F.abbrev(lifetime) + " VPH", null,
          settings.vphBackend ? "average since upload — live velocity is building" : "views per hour (lifetime average)"));
      }
      if (settings.vphBackend) queueVph(card);
    }

    // Outlier multiplier vs the channel median (colored by tier)
    if (settings.badges) {
      const k = fmtKey(card);
      const base = baselineFor(card);
      if (base == null) {
        let s = pendingOutlier.get(k);
        if (!s) { s = new Set(); pendingOutlier.set(k, s); }
        s.add(card.el);
      } else {
        const s = pendingOutlier.get(k);
        if (s) s.delete(card.el);
        const mult = Outlier.multiplier(card.views, base);
        if (mult != null) {
          const b = Outlier.bracket(mult);
          row.appendChild(pill(b.label, b.tier === "normal" ? null : b.color, "outlier vs channel median — " + b.note));
        }
      }
    }

    if (!row.childNodes.length) row.remove();

    // Subscriber count — shown BESIDE the channel name (vidIQ-style), not in the pills row.
    if (settings.subBadges && card.channelHref) {
      const key = Cards.channelKey(card.channelHref);
      if (key) {
        let set = visibleByChannel.get(key);
        if (!set) { set = new Set(); visibleByChannel.set(key, set); }
        set.add(card.el);
        const subs = subCache.get(key);
        if (subs !== undefined) { if (subs != null) ensureSubPill(card, subs); }
        else queueSub(key);
      }
    }
  }

  function channelNameEl(card) {
    const links = [...card.el.querySelectorAll("a[href]")];
    // Prefer the EXACT link the sub count was fetched for, so the pill never sits
    // beside a different channel than the number it shows.
    if (card.channelHref) {
      const exact = links.find((a) => a.getAttribute("href") === card.channelHref && (a.textContent || "").trim());
      if (exact) return exact;
    }
    return (
      card.el.querySelector("ytd-channel-name a, #channel-name a") ||
      links.find((a) => {
        const h = a.getAttribute("href") || "";
        return /\/(@|channel\/|user\/|c\/)/.test(h) && !/\/watch|\/shorts/.test(h) && (a.textContent || "").trim();
      })
    );
  }
  function ensureSubPill(card, subs) {
    const name = channelNameEl(card);
    if (!name) return;
    let el = name.nextElementSibling;
    if (!el || !el.classList || !el.classList.contains("tiq-sub")) {
      el = document.createElement("span");
      el.className = "tiq-sub";
      name.insertAdjacentElement("afterend", el);
    }
    el.textContent = F.abbrev(subs) + " subscribers";
    el.style.cssText =
      "display:inline-flex;align-items:center;margin-left:6px;padding:1px 7px;border-radius:4px;" +
      "font:600 11px/1.6 Inter,system-ui,sans-serif;color:#3ea6ff;background:rgba(62,166,255,.13);" +
      "vertical-align:middle;white-space:nowrap;";
  }

  function queueSub(key) {
    if (subCache.has(key) || subPending.has(key)) return;
    subPending.add(key);
    if (subFlushTimer) return;
    subFlushTimer = setTimeout(flushSubs, 250); // start fast
  }
  // Resolve channels with a bounded concurrency POOL, repainting each channel the
  // moment its own fetch lands (not in synchronized waves) so the feed fills in
  // fast. The worker caches 7 days, so repeat visits are instant.
  async function flushSubs() {
    subFlushTimer = null;
    const keys = [...subPending];
    subPending.clear();
    let idx = 0;
    const CONC = 8;
    async function worker() {
      while (idx < keys.length) {
        const k = keys[idx++];
        const target = k.indexOf("channel/") === 0 ? k.replace("channel/", "") : k; // @handle or UC…
        try { const r = await bg({ type: "channelStats", target }); subCache.set(k, r && r.ok ? r.subs : null); }
        catch (e) { subCache.set(k, null); }
        repaintChannels([k]); // paint this channel as soon as it resolves
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONC, keys.length) }, worker));
  }
  function repaintChannels(keys) {
    keys.forEach((k) => {
      const set = visibleByChannel.get(k);
      if (!set) return;
      set.forEach((el) => {
        if (!document.contains(el)) { set.delete(el); return; } // drop detached nodes
        const c = Cards.parse(el);
        if (c) paint(c);
      });
    });
  }

  // Debounced scan: record every card's views first (builds the per-channel
  // baseline), then paint each new card. Re-paints if a card is recycled or if
  // YouTube wiped our pill row. Debounce + dedupe keeps it light.
  function scan() {
    scanTimer = null;
    if (!settings.badges && !settings.subBadges) return;
    // The card currently showing a hover-preview must NOT be re-touched — re-painting it
    // mutates the DOM and restarts YouTube's preview (the ~2s play→restart loop).
    let previewing = null;
    const vp = document.querySelector("ytd-video-preview");
    if (vp && vp.closest) previewing = vp.closest(Cards.CARD_SEL);
    document.querySelectorAll(Cards.CARD_SEL).forEach((el) => {
      try {
        if (previewing && el === previewing) return;
        if (el.matches("yt-lockup-view-model") && el.closest("ytd-rich-item-renderer")) return;
        // Cheap gate FIRST: skip a full parse() for cards already painted for this video.
        const vid = Cards.quickId(el);
        if (!vid) return;
        if (el.dataset.tiqVid === vid && el.querySelector(".tiq-pills")) return;
        const card = Cards.parse(el);
        if (!card) return;
        record(card); // build the baseline (deduped by videoId)
        el.dataset.tiqVid = vid;
        ric(() => { try { paint(card); } catch (e) {} });
      } catch (e) {}
    });
  }
  function scanSoon() { if (!scanTimer) scanTimer = setTimeout(scan, 200); }

  // YouTube recycles DOM and swaps pages; drop per-page accumulation so it can't grow forever.
  function resetTransient() {
    channelViews.clear();
    visibleByChannel.clear();
    pendingOutlier.clear();
    document.querySelectorAll("[data-tiq-vid]").forEach((el) => delete el.dataset.tiqVid);
  }

  function start() {
    if (started) return;
    started = true;
    // Only re-scan when a real video CARD is added — NOT on every DOM mutation.
    // YouTube churns thousands of mutations (hover-preview playback, thumbnail
    // lazy-loads, metadata updates); reacting to all of them starved the main thread
    // and made thumbnails flash black ("preview glitch"). Also ignore our OWN pill/sub
    // insertions so painting can't feedback-trigger another scan.
    mo = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          const cl = n.classList;
          if (cl && (cl.contains("tiq-pills") || cl.contains("tiq-sub"))) continue;
          // Hover-preview churn: YouTube moves <ytd-video-preview> (an inline player)
          // into the hovered card and mutates it constantly. Reacting to that re-painted
          // the card and made YouTube restart the preview in a ~2s loop — so ignore it.
          if (n.tagName === "YTD-VIDEO-PREVIEW" || (n.closest && n.closest("ytd-video-preview"))) continue;
          if ((n.matches && n.matches(Cards.CARD_SEL)) || (n.querySelector && n.querySelector(Cards.CARD_SEL))) {
            scanSoon();
            return;
          }
        }
      }
    });
    const target = document.querySelector("ytd-app") || document.body;
    if (target) mo.observe(target, { childList: true, subtree: true });
    document.addEventListener("yt-navigate-finish", () => { resetTransient(); scanSoon(); }, true);
    scanSoon();
  }
  function clearAll() {
    document.querySelectorAll(".tiq-pills, .tiq-sub").forEach((b) => b.remove());
    document.querySelectorAll("[data-tiq-vid]").forEach((el) => delete el.dataset.tiqVid);
    channelViews.clear();
    visibleByChannel.clear();
    pendingOutlier.clear();
  }

  function init(s) {
    Object.assign(settings, s || {});
    if (!settings.badges && !settings.subBadges) { if (started) clearAll(); return; }
    start();
    scanSoon();
  }
  function update(s) {
    Object.assign(settings, s || {});
    if (!settings.badges && !settings.subBadges) { if (started) clearAll(); return; }
    clearAll(); // re-evaluate with new settings
    if (!started) start();
    scanSoon();
  }

  // refresh() lets the content orchestrator trigger a scan from its own (working)
  // render loop, so pills paint even if our MutationObserver missed a mutation.
  function refresh(s) { if (s) Object.assign(settings, s); if (!started) start(); scanSoon(); }

  root.TIQBadges = { init, update, refresh };
})(typeof globalThis !== "undefined" ? globalThis : window);
