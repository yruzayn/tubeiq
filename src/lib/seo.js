/* TubeIQ — SEO scoring. Attaches to globalThis.TIQSeo.
   Pure function over scraped video metadata; mirrors vidIQ's checklist idea. */
(function (root) {
  "use strict";

  const STOP = new Set(
    ("the a an and or but to of in on for with at by from is are was be this that " +
      "you your my our it its as how why what when new video best vs your")
      .split(" ")
  );

  function words(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s#]/gu, " ")
      .split(/\s+/)
      .filter(Boolean);
  }

  function significant(str) {
    return words(str).filter((w) => w.length > 2 && !STOP.has(w) && !w.startsWith("#"));
  }

  /* Top keywords by frequency across title + description + tags */
  function keywords(d, limit) {
    const counts = new Map();
    const bump = (arr, weight) => {
      for (const w of arr) counts.set(w, (counts.get(w) || 0) + weight);
    };
    bump(significant(d.title), 3);
    bump(significant(d.description), 1);
    (d.keywords || []).forEach((k) => bump(significant(k), 2));
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit || 12)
      .map(([word, score]) => ({ word, score }));
  }

  function analyze(d) {
    const title = d.title || "";
    const desc = d.description || "";
    const tags = d.keywords || [];
    const hashtags = (title + " " + desc).match(/#[\p{L}\p{N}_]+/gu) || [];
    const links = desc.match(/https?:\/\/\S+/g) || [];
    const timestamps = desc.match(/(?:^|\s)\d{1,2}:\d{2}(?::\d{2})?\b/g) || [];

    const titleWords = new Set(significant(title));
    const descWords = new Set(significant(desc));
    let shared = 0;
    titleWords.forEach((w) => descWords.has(w) && shared++);

    const checks = [];
    const add = (label, status, detail, weight) =>
      checks.push({ label, status, detail, weight });

    // status: good=1, warn=0.5, bad=0
    const tl = title.length;
    add(
      "Title length",
      tl >= 30 && tl <= 70 ? "good" : tl >= 15 && tl <= 100 ? "warn" : "bad",
      `${tl} chars (ideal 30–70)`,
      18
    );

    const dl = desc.length;
    add(
      "Description length",
      dl >= 250 ? "good" : dl >= 100 ? "warn" : "bad",
      `${dl} chars (aim 250+)`,
      18
    );

    add(
      "Tags",
      tags.length >= 8 ? "good" : tags.length >= 3 ? "warn" : "bad",
      `${tags.length} tags (aim 8+)`,
      16
    );

    add(
      "Keyword consistency",
      shared >= 3 ? "good" : shared >= 1 ? "warn" : "bad",
      `${shared} title words reused in description`,
      12
    );

    const hc = hashtags.length;
    add(
      "Hashtags",
      hc >= 1 && hc <= 3 ? "good" : hc === 0 || hc <= 14 ? "warn" : "bad",
      hc === 0 ? "none (add 1–3)" : `${hc} (ideal 1–3; YouTube ignores 15+)`,
      8
    );

    add(
      "Description links",
      links.length >= 1 ? "good" : "warn",
      `${links.length} link${links.length === 1 ? "" : "s"} (add CTAs/socials)`,
      8
    );

    add(
      "Chapters / timestamps",
      timestamps.length >= 3 ? "good" : "warn",
      timestamps.length >= 3 ? `${timestamps.length} timestamps` : "add 3+ for chapters",
      8
    );

    add(
      "Compelling title",
      /\d/.test(title) || /[\[(]/.test(title) ? "good" : "warn",
      "use a number or bracketed hook",
      6
    );

    add(
      "Front-loaded keyword",
      titleWords.size && significant(desc.slice(0, 150)).some((w) => titleWords.has(w))
        ? "good"
        : "warn",
      "repeat the main keyword in the first line",
      6
    );

    const factor = { good: 1, warn: 0.5, bad: 0 };
    let score = 0,
      total = 0;
    for (const c of checks) {
      score += factor[c.status] * c.weight;
      total += c.weight;
    }
    score = Math.round((score / total) * 100);
    const grade =
      score >= 85 ? "A" : score >= 70 ? "B" : score >= 55 ? "C" : score >= 40 ? "D" : "E";

    return { score, grade, checks, keywords: keywords(d) };
  }

  root.TIQSeo = { analyze, keywords };
})(typeof globalThis !== "undefined" ? globalThis : window);
