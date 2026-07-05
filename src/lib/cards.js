/* TubeIQ — parse video "cards" on any YouTube surface. globalThis.TIQCards.
   Handles BOTH the legacy ytd-*-renderer elements and the 2025+ lockup-view-model
   layout. Reads only what's already rendered (no network) — used by the badge
   overlay, channel panel, and export fallback. */
(function (root) {
  "use strict";
  const F = root.TIQFormat;

  function parseViews(text) {
    if (!text) return null;
    if (/no views/i.test(text)) return 0;
    if (/watching|premiere|waiting/i.test(text)) return null; // live/upcoming
    const m = text.match(/([\d.,]+\s*[KMB]?)\s*views?/i);
    return m ? F.parseHuman(m[1]) : null;
  }
  function parseAgeDays(text) {
    if (!text) return null;
    const m = text.match(/(\d+)\s*(second|minute|hour|day|week|month|year)s?\s*ago/i);
    if (!m) return null;
    const n = +m[1];
    const unit = { second: 1 / 86400, minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7, month: 30.44, year: 365 }[m[2].toLowerCase()];
    return n * unit;
  }
  function parseDurationSec(text) {
    if (!text) return null;
    const m = text.match(/(?:(\d+):)?(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
  }
  /* "4 minutes, 18 seconds" / "1 hour, 2 minutes" — from the thumbnail aria-label */
  function parseDurationWords(s) {
    if (!s) return null;
    const h = /(\d+)\s*hour/i.exec(s), m = /(\d+)\s*minute/i.exec(s), sec = /(\d+)\s*second/i.exec(s);
    if (!h && !m && !sec) return null;
    return (h ? +h[1] : 0) * 3600 + (m ? +m[1] : 0) * 60 + (sec ? +sec[1] : 0);
  }
  function videoIdFromHref(href) {
    if (!href) return null;
    let m = href.match(/[?&]v=([\w-]{6,})/);
    if (m) return m[1];
    m = href.match(/\/shorts\/([\w-]{6,})/);
    return m ? m[1] : null;
  }
  /* Cheap videoId read (1 querySelector) — lets callers skip a full parse() of
     cards that are already processed. */
  function quickId(card) {
    const a =
      card.querySelector("a#thumbnail[href]") ||
      card.querySelector('a[href*="/watch?v="]') ||
      card.querySelector('a[href^="/shorts/"]');
    return a ? videoIdFromHref(a.getAttribute("href") || "") : null;
  }

  const CARD_SEL =
    "ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, " +
    "ytd-compact-video-renderer, ytd-playlist-video-renderer, yt-lockup-view-model";

  function textOf(el) {
    return el ? (el.textContent || "").trim() : "";
  }

  /* Parse a single card element; null if it isn't a video card. */
  function parse(card) {
    const anchor =
      card.querySelector('a#thumbnail[href]') ||
      card.querySelector('a[href*="/watch?v="]') ||
      card.querySelector('a[href^="/shorts/"]');
    if (!anchor) return null;
    const href = anchor.getAttribute("href") || "";
    const videoId = videoIdFromHref(href);
    if (!videoId) return null;

    const isShort = /\/shorts\//.test(href);
    const titleEl =
      card.querySelector("#video-title") ||
      card.querySelector("a.ytLockupMetadataViewModelTitle, h3 a, .yt-lockup-metadata-view-model-wiz__title");
    const title = (titleEl && (titleEl.getAttribute("title") || textOf(titleEl))) || anchor.getAttribute("title") || "";

    // metadata text runs (views / age) — works for both layouts
    const runs = [];
    card
      .querySelectorAll(
        "#metadata-line .inline-metadata-item, .ytContentMetadataViewModelMetadataText, " +
          ".yt-content-metadata-view-model-wiz__metadata-text, #metadata span, .ytd-video-meta-block span"
      )
      .forEach((s) => { const t = textOf(s); if (t) runs.push(t); });

    let views = null, ageDays = null;
    for (const r of runs) {
      if (views == null) { const v = parseViews(r); if (v != null) views = v; }
      if (ageDays == null) { const a = parseAgeDays(r); if (a != null) ageDays = a; }
    }

    // duration overlay (legacy + lockup badge forms), with an aria-label fallback
    let durationSec = parseDurationSec(textOf(card.querySelector(
      "ytd-thumbnail-overlay-time-status-renderer, .ytThumbnailOverlayBadgeViewModelBadge, " +
        ".badge-shape__text, badge-shape .badge-shape__text, .ytThumbnailOverlayBadgeViewModelHost, " +
        ".yt-badge-shape__text, [class*='time-status'], [class*='TimeStatus'], #time-status"
    )));
    // aria-label on the thumbnail anchor usually carries duration + views + age
    const aria = anchor.getAttribute("aria-label") || (titleEl && titleEl.getAttribute("aria-label")) || "";
    if (durationSec == null) durationSec = parseDurationWords(aria);
    if (views == null) views = parseViews(aria);
    if (ageDays == null) ageDays = parseAgeDays(aria);

    const chLink = card.querySelector(
      'ytd-channel-name a, #channel-name a, a[href^="/@"], a[href^="/channel/"], a[href^="/user/"], a[href^="/c/"]'
    );
    const channelHref = chLink ? chLink.getAttribute("href") : null;
    const channelName = chLink ? textOf(chLink) : "";

    return {
      el: card, anchor, videoId, title, href,
      isShort: isShort || (durationSec != null && durationSec <= 60),
      views, ageDays, durationSec, channelHref, channelName,
    };
  }

  /* All parseable video cards under root (default document). */
  function all(rootEl) {
    const out = [];
    (rootEl || document).querySelectorAll(CARD_SEL).forEach((c) => {
      // a lockup may be nested in a rich-item — avoid double counting
      if (c.matches("yt-lockup-view-model") && c.closest("ytd-rich-item-renderer")) return;
      const p = parse(c);
      if (p) out.push(p);
    });
    return out;
  }

  function channelKey(href) {
    if (!href) return null;
    const m = href.match(/\/(channel\/UC[\w-]+|@[\w.-]+|user\/[\w.-]+|c\/[\w.-]+)/);
    return m ? m[1] : href;
  }

  root.TIQCards = { parse, all, quickId, parseViews, parseAgeDays, parseDurationSec, videoIdFromHref, channelKey, CARD_SEL };
})(typeof globalThis !== "undefined" ? globalThis : window);
