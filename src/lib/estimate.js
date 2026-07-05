/* TubeIQ — revenue & monetization ESTIMATES. Attaches to globalThis.TIQEstimate.
   Everything here is an estimate by design — YouTube does not publish revenue.
   We present honest RANGES and label them, never a single fake number. */
(function (root) {
  "use strict";

  /* Creator-net RPM ranges ($ earned per 1,000 views, after YouTube's 45% cut),
     by niche, for a mainly US/UK/CA/AU audience. Wide on purpose; aggregated from
     public 2025-2026 RPM reporting (no official source — store ranges, not points).
     Geography/length/season multipliers below adjust these. */
  const RPM = {
    finance: [10, 25],
    business: [15, 30],
    realestate: [7, 17],
    tech: [15, 25],
    education: [8, 15],
    howto: [8, 15],
    health: [7, 22],
    beauty: [4, 12],
    news: [4, 12],
    food: [6, 12],
    travel: [6, 12],
    vlog: [3, 6],
    lifestyle: [3, 6],
    gaming: [2, 5],
    entertainment: [2, 5],
    comedy: [2, 5],
    kids: [1, 4],
    music: [1, 3],
    default: [3, 8],
  };

  const NICHES = Object.keys(RPM).filter((k) => k !== "default");

  const NICHE_LABEL = {
    finance: "Finance", business: "Business", realestate: "Real estate", tech: "Tech",
    education: "Education", howto: "How-to", health: "Health", beauty: "Beauty",
    news: "News", food: "Food", travel: "Travel", vlog: "Vlog", lifestyle: "Lifestyle",
    gaming: "Gaming", entertainment: "Entertainment", comedy: "Comedy", kids: "Kids",
    music: "Music", default: "General",
  };

  /* Audience geography — the single biggest reason third-party estimates are wrong.
     US/UK/CA/AU views pay ~3-5x more than tier-3 views. Default to US-heavy because
     the RPM bands above are US-based; the user dials it down for their real audience. */
  const GEO = {
    us:    { label: "US/UK/CA/AU audience", factor: 1.0 },
    mixed: { label: "Mixed / worldwide",    factor: 0.5 },
    tier3: { label: "India/SEA/LATAM",      factor: 0.25 },
  };
  function geoFactor(geo) {
    const g = GEO[geo] || GEO.us;
    return { factor: g.factor, label: g.label, key: GEO[geo] ? geo : "us" };
  }

  /* A haircut on the per-monetized-view RPM bands above, since not every view earns
     the headline rate — Shorts, ad-blockers, low ad-fill, unsold inventory. The GEO
     factor already discounts for audience location, so this stays mild; together they
     land a small general channel near vidIQ's conservative single number. */
  const MONETIZED_FRACTION = 0.85;

  /* Video length → mid-roll ad density. 8+ min videos can run mid-rolls, which
     multiplies ad impressions per view. */
  function lengthFactor(sec) {
    if (sec == null || !isFinite(sec)) return { factor: 1, label: "length unknown" };
    if (sec < 480) return { factor: 1.0, label: "under 8 min · no mid-roll" };
    if (sec < 720) return { factor: 1.5, label: "8–12 min · 1 mid-roll" };
    return { factor: 2.2, label: "12 min+ · mid-rolls" };
  }

  /* Seasonality of ad rates: Q4 peaks (Dec ~1.4x), January bottoms (~0.8x).
     month = 0-11; null = spread year-round (old videos) → neutral 1.0. */
  const SEASON = [0.80, 0.85, 0.95, 0.95, 1.0, 0.95, 0.95, 0.95, 1.0, 1.10, 1.30, 1.40];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function seasonFactor(month) {
    if (month == null || month < 0 || month > 11) return { factor: 1, label: "year-round" };
    return { factor: SEASON[month], label: MONTHS[month] + " ad rates" };
  }

  /* Map a YouTube category / free-text to a niche key. */
  function nicheFromCategory(cat) {
    const c = (cat || "").toLowerCase();
    const map = [
      ["finance", "finance"], ["money", "finance"], ["invest", "finance"],
      ["business", "business"], ["market", "business"],
      ["tech", "tech"], ["science & technology", "tech"], ["software", "tech"],
      ["education", "education"], ["howto", "howto"], ["how-to", "howto"], ["style", "beauty"],
      ["real estate", "realestate"], ["health", "health"], ["fitness", "health"],
      ["news", "news"], ["politics", "news"],
      ["travel", "travel"], ["food", "food"], ["cooking", "food"],
      ["gaming", "gaming"], ["game", "gaming"],
      ["comedy", "comedy"], ["entertainment", "entertainment"], ["film", "entertainment"],
      ["beauty", "beauty"], ["people & blogs", "vlog"], ["vlog", "vlog"], ["lifestyle", "lifestyle"],
      ["music", "music"], ["kids", "kids"], ["children", "kids"],
    ];
    for (const [needle, key] of map) if (c.includes(needle)) return key;
    return "default";
  }

  /* Revenue estimate from a view count + niche, adjusted for audience geography,
     video length (mid-rolls), and season. opts = {geo, lengthSeconds, month}; all
     optional — with none passed it reduces to the plain US views×RPM estimate, so
     the 2-arg callers (channel panel, export) keep working unchanged.
     Returns {lo, mid, hi, rpm, effRpm, mult, geo, length, season}. */
  function revenueRange(views, niche, opts) {
    const r = RPM[niche] || RPM.default;
    opts = opts || {};
    const geo = geoFactor(opts.geo);
    const length = lengthFactor(opts.lengthSeconds);
    const season = opts.month != null ? seasonFactor(opts.month) : seasonFactor(null);
    const mult = geo.factor * length.factor * season.factor * MONETIZED_FRACTION;
    const effRpm = [r[0] * mult, r[1] * mult];
    if (views == null || !isFinite(views)) return { lo: null, mid: null, hi: null, rpm: r, effRpm, mult, geo, length, season };
    const lo = (views / 1000) * effRpm[0];
    const hi = (views / 1000) * effRpm[1];
    return { lo, mid: (lo + hi) / 2, hi, rpm: r, effRpm, mult, geo, length, season };
  }

  function money(n) {
    if (n == null || !isFinite(n)) return "—";
    if (n >= 1e6) return "$" + (n / 1e6).toFixed(1) + "M";
    if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
    return "$" + Math.round(n);
  }
  function moneyRange(lo, hi) {
    if (lo == null || hi == null) return "—";
    return money(lo) + "–" + money(hi);
  }

  /* Combine public monetization signals into a verdict.
     signals: {hasJoin, hasSuperThanks, hasStore, adsSeen, subs, meetsThreshold}
     Returns {status: 'likely'|'possible'|'unlikely'|'unknown', label, reasons[]}. */
  function monetization(signals) {
    const s = signals || {};
    const reasons = [];
    if (s.hasJoin) reasons.push("channel memberships (Join)");
    if (s.hasSuperThanks) reasons.push("Super Thanks");
    if (s.hasStore) reasons.push("store / merch");
    if (s.adsSeen) reasons.push("ads on videos");
    if (s.meetsThreshold) reasons.push("1,000+ subscribers");
    // Binary verdict (confident UI): monetized if any YPP-gated feature is present
    // or the channel clears the size threshold; otherwise not.
    const yes = !!(s.hasJoin || s.hasSuperThanks || s.hasStore || s.adsSeen || s.meetsThreshold);
    return { status: yes ? "yes" : "no", label: yes ? "Monetized" : "Not monetized", reasons };
  }

  root.TIQEstimate = { RPM, NICHES, NICHE_LABEL, GEO, nicheFromCategory, geoFactor, lengthFactor, seasonFactor, revenueRange, money, moneyRange, monetization };
})(typeof globalThis !== "undefined" ? globalThis : window);
