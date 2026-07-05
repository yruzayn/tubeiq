/* TubeIQ — formatting helpers. Attaches to globalThis.TIQFormat.
   Loaded both as a content script and via <script> in popup/options. */
(function (root) {
  "use strict";

  function abbrev(n) {
    if (n == null || isNaN(n)) return "—";
    n = Number(n);
    const sign = n < 0 ? "-" : "";
    n = Math.abs(n);
    if (n < 1000) return sign + Math.round(n);
    const units = [
      { v: 1e9, s: "B" },
      { v: 1e6, s: "M" },
      { v: 1e3, s: "K" },
    ];
    for (const u of units) {
      if (n >= u.v) {
        const x = n / u.v;
        const str = x >= 100 ? x.toFixed(0) : x.toFixed(1).replace(/\.0$/, "");
        return sign + str + u.s;
      }
    }
    return sign + n;
  }

  function comma(n) {
    if (n == null || isNaN(n)) return "—";
    return Number(n).toLocaleString("en-US");
  }

  /* Parse "1.2M", "12,345", "3.4K subscribers" -> number */
  function parseHuman(str) {
    if (str == null) return null;
    if (typeof str === "number") return str;
    const s = String(str).replace(/,/g, "").trim();
    const m = s.match(/([\d.]+)\s*([kmb])?/i);
    if (!m) return null;
    let n = parseFloat(m[1]);
    if (isNaN(n)) return null;
    const u = (m[2] || "").toLowerCase();
    if (u === "k") n *= 1e3;
    else if (u === "m") n *= 1e6;
    else if (u === "b") n *= 1e9;
    return Math.round(n);
  }

  function pct(n, digits) {
    if (n == null || isNaN(n)) return "—";
    return (n * 100).toFixed(digits == null ? 2 : digits) + "%";
  }

  function duration(sec) {
    sec = Math.round(Number(sec) || 0);
    if (!sec) return "—";
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (x) => String(x).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  /* date|string -> "3 days ago" */
  function timeAgo(input) {
    const d = input instanceof Date ? input : new Date(input);
    if (isNaN(d.getTime())) return "—";
    const diff = Date.now() - d.getTime();
    const abs = Math.abs(diff);
    const map = [
      ["year", 365 * 864e5],
      ["month", 30 * 864e5],
      ["week", 7 * 864e5],
      ["day", 864e5],
      ["hour", 36e5],
      ["minute", 6e4],
    ];
    for (const [label, ms] of map) {
      const v = Math.floor(abs / ms);
      if (v >= 1) return `${v} ${label}${v > 1 ? "s" : ""} ${diff >= 0 ? "ago" : "from now"}`;
    }
    return "just now";
  }

  /* Hours since a date (>= 1), for velocity math. */
  function hoursSince(input) {
    const d = input instanceof Date ? input : new Date(input);
    if (isNaN(d.getTime())) return null;
    return Math.max(1, (Date.now() - d.getTime()) / 36e5);
  }

  // Exact upload date + time in the VIEWER's local timezone, 12-hour clock.
  // YouTube's publishDate is a full ISO timestamp with offset (e.g. ...T18:00:03-07:00),
  // so new Date() + toLocale* render it correctly in whatever timezone the device is in.
  // → "Jun 23, 2026 at 6:00 AM"
  function localDateTime(input) {
    if (!input) return "";
    const d = input instanceof Date ? input : new Date(input);
    if (isNaN(d.getTime())) return "";
    try {
      const date = d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
      const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: true });
      return date + " at " + time;
    } catch (e) { return ""; }
  }

  root.TIQFormat = { abbrev, comma, parseHuman, pct, duration, timeAgo, hoursSince, localDateTime };
})(typeof globalThis !== "undefined" ? globalThis : window);
