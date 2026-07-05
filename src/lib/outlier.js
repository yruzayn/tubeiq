/* TubeIQ — outlier scoring. Attaches to globalThis.TIQOutlier.
   outlier multiplier = a video's views / the channel's BASELINE (median) views,
   computed per format (long-form vs Shorts). Mirrors vidIQ/OutlierKit brackets. */
(function (root) {
  "use strict";

  function median(nums) {
    const a = (nums || [])
      .filter((n) => typeof n === "number" && isFinite(n) && n >= 0)
      .sort((x, y) => x - y);
    if (!a.length) return null;
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  /* Baseline over recent videos; exclude the video being scored optionally. */
  function baseline(views) {
    return median(views);
  }

  function multiplier(view, base) {
    if (base == null || base <= 0 || view == null) return null;
    return view / base;
  }

  /* Color brackets — industry-consistent (grey<2, blue2-5, purple5-10, red10-20, magenta20+). */
  function bracket(x) {
    if (x == null) return { label: "—", color: "#9aa0b4", tier: "none", note: "" };
    const r1 = x.toFixed(1).replace(/\.0$/, "");
    if (x < 2) return { label: r1 + "x", color: "#9aa0b4", tier: "normal", note: "around the channel norm" };
    if (x < 5) return { label: r1 + "x", color: "#1f9dff", tier: "solid", note: "solid over-performer" };
    if (x < 10) return { label: r1 + "x", color: "#a855f7", tier: "strong", note: "strong / likely viral" };
    if (x < 20) return { label: Math.round(x) + "x", color: "#ff4040", tier: "exceptional", note: "exceptional" };
    return { label: Math.round(x) + "x", color: "#ff1fc1", tier: "extreme", note: "extreme — usually external-driven" };
  }

  /* Given a list of {views, isShort} and a target video, score it against its
     own format's baseline. Returns {mult, base, bracket}. */
  function scoreVideo(target, videos) {
    const isShort = !!target.isShort;
    const sameFormat = videos.filter((v) => !!v.isShort === isShort && v.views != null);
    const base = baseline(sameFormat.map((v) => v.views));
    const mult = multiplier(target.views, base);
    return { mult, base, bracket: bracket(mult) };
  }

  root.TIQOutlier = { median, baseline, multiplier, bracket, scoreVideo };
})(typeof globalThis !== "undefined" ? globalThis : window);
