/* TubeIQ — UI layer (runs in isolated content-script world).
   Builds the panels inside a Shadow DOM so YouTube's stylesheet can't leak in.
   Exposes globalThis.TIQUI. Pure rendering + event wiring via passed handlers. */
(function (root) {
  "use strict";
  const F = root.TIQFormat;
  const Est = root.TIQEstimate;
  // "Check with AI" is parked as a DRAFT for now (works, but hidden). Flip to true
  // to bring the button + youchat drive flow back into the watch panel.
  const DRAFT_CHECK_AI = false;

  const LOGO = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <rect x="2" y="13" width="3.4" height="7" rx="1" fill="#fff"/>
    <rect x="7" y="9" width="3.4" height="11" rx="1" fill="#fff"/>
    <rect x="12" y="5" width="3.4" height="15" rx="1" fill="#fff"/>
    <path d="M16.5 4.5 L22 8 L16.5 11.5 Z" fill="#fff"/></svg>`;

  const CSS = `
  :host { all: initial; }
  *,*::before,*::after { box-sizing: border-box; }
  .wrap {
    font-family: "Inter", system-ui, -apple-system, "Segoe UI", sans-serif;
    color: #e8e8f0; background: #12131c; border: 1px solid rgba(255,255,255,.09);
    border-radius: 14px; overflow: hidden; margin: 0 0 16px; line-height: 1.35;
    box-shadow: 0 8px 30px rgba(0,0,0,.35);
  }
  .hd {
    display: flex; align-items: center; gap: 8px; padding: 11px 13px;
    background: linear-gradient(100deg,#ff1f52,#b21bd0); cursor: pointer; user-select: none;
  }
  .hd .name { font-weight: 700; font-size: 14px; letter-spacing: .2px; flex: 1; }
  .hd .gear, .hd .chev { opacity: .85; display: grid; place-items: center; width: 22px; height: 22px;
    border-radius: 6px; }
  .hd .gear:hover, .hd .chev:hover { background: rgba(255,255,255,.18); opacity: 1; }
  .hd svg { display: block; }
  .body { padding: 13px; display: flex; flex-direction: column; gap: 13px; }
  .wrap.collapsed .body { display: none; }
  .wrap.collapsed .chev svg { transform: rotate(-90deg); }

  .scoreRow { display: flex; align-items: center; gap: 14px; }
  .gauge { width: 66px; height: 66px; border-radius: 50%; flex: none;
    background: conic-gradient(var(--c) calc(var(--p)*1%), rgba(255,255,255,.10) 0);
    display: grid; place-items: center; }
  .gauge .in { width: 52px; height: 52px; border-radius: 50%; background: #12131c;
    display: grid; place-items: center; text-align: center; }
  .gauge b { font-size: 19px; line-height: 1; }
  .gauge span { font-size: 9px; color: #9aa0b4; }
  .scoreMeta .g { font-size: 13px; font-weight: 700; }
  .scoreMeta .lbl { font-size: 11px; color: #9aa0b4; text-transform: uppercase; letter-spacing: .6px; }
  .grade { display: inline-block; min-width: 22px; padding: 1px 7px; border-radius: 6px;
    font-weight: 800; font-size: 13px; margin-right: 6px; color: #12131c; }

  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .tile { background: #1b1d29; border: 1px solid rgba(255,255,255,.06); border-radius: 10px;
    padding: 9px 10px; }
  .tile .v { font-size: 17px; font-weight: 700; }
  .tile .k { font-size: 10.5px; color: #9aa0b4; text-transform: uppercase; letter-spacing: .5px; margin-top: 2px; }
  .tile.accent .v { color: #ff5e86; }

  .sec-title { font-size: 11px; color: #9aa0b4; text-transform: uppercase; letter-spacing: .7px;
    margin: 0 0 4px; font-weight: 700; }

  .checks { display: flex; flex-direction: column; gap: 6px; }
  .check { display: flex; align-items: flex-start; gap: 8px; font-size: 12.5px; }
  .dot { width: 9px; height: 9px; border-radius: 50%; margin-top: 4px; flex: none; }
  .dot.good { background: #2bd576; } .dot.warn { background: #ffce4d; } .dot.bad { background: #ff5d5d; }
  .check .l { font-weight: 600; } .check .d { color: #9aa0b4; }

  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { background: #232634; border: 1px solid rgba(255,255,255,.07); color: #d7d9e6;
    font-size: 11.5px; padding: 3px 8px; border-radius: 20px; cursor: default; }
  .chip.kw { background: #2a1b2f; border-color: rgba(255,94,134,.3); }

  .btn { appearance: none; border: 0; cursor: pointer; font: inherit; font-weight: 600;
    border-radius: 8px; padding: 8px 12px; color: #fff;
    background: linear-gradient(100deg,#ff1f52,#b21bd0); }
  .btn:hover { filter: brightness(1.08); }
  .btn.sm { padding: 5px 10px; font-size: 12px; }
  .btn.ghost { background: #232634; color: #e8e8f0; border: 1px solid rgba(255,255,255,.08); }
  .row { display: flex; gap: 8px; align-items: center; }
  .muted { color: #9aa0b4; font-size: 12px; }
  .between { display: flex; align-items: center; justify-content: space-between; gap: 8px; }

  .rev { background: #1b1d29; border: 1px solid rgba(255,255,255,.06); border-radius: 10px;
    padding: 11px; display: flex; flex-direction: column; gap: 7px; }
  .rev-val { font-size: 22px; font-weight: 800; color: #4ae08a; line-height: 1.1; }
  .rev-ctrls { display: flex; gap: 6px; }
  .rev-ctrls select { flex: 1; min-width: 0; background: #12131c; color: #e8e8f0;
    border: 1px solid rgba(255,255,255,.12); border-radius: 7px; padding: 5px 6px;
    font: inherit; font-size: 11.5px; cursor: pointer; }
  .rev-ctrls select:focus { outline: none; border-color: #4ae08a; }
  .rev .btn { align-self: flex-start; margin-top: 1px; }
  .rev .btn[disabled] { opacity: .6; cursor: default; }
  .rev-ai { font-size: 11.5px; color: #d7e7df; background: #12131c; line-height: 1.45;
    border: 1px solid rgba(74,224,138,.28); border-radius: 8px; padding: 8px 9px; }
  .rev-ai .src { color: #8fb7a6; }
  [hidden] { display: none !important; }

  .grid.mini { grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); }
  .prog { background: #1b1d29; border: 1px solid rgba(255,255,255,.06); border-radius: 10px;
    padding: 11px; display: flex; flex-direction: column; gap: 8px; }
  .prog-chart { width: 100%; height: 44px; display: block; }
  .prog-chart-wrap { position: relative; height: 44px; cursor: crosshair; }
  .prog-dot { position: absolute; width: 9px; height: 9px; border-radius: 50%; background: #4ae08a;
    border: 2px solid #12131c; transform: translate(-50%, -50%); pointer-events: none; display: none; }
  .prog-cursor { position: absolute; top: 0; bottom: 0; width: 1px; background: rgba(74,224,138,.35);
    transform: translateX(-50%); pointer-events: none; display: none; }
  .prog-tip { position: absolute; transform: translate(-50%, -135%); background: #0d0f14; color: #e8e8f0;
    border: 1px solid rgba(74,224,138,.4); border-radius: 6px; padding: 4px 7px; font-size: 11px;
    white-space: nowrap; pointer-events: none; display: none; z-index: 3; }
  .prog-rows { display: flex; flex-direction: column; gap: 3px; }
  .prog-row { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; }
  .prog-row .d { color: #9aa0b4; flex: 1; } .prog-row .g { color: #e8e8f0; } .prog-row .r { color: #4ae08a; min-width: 54px; text-align: right; }
  .prog-total { display: flex; justify-content: space-between; font-size: 12.5px; font-weight: 700;
    border-top: 1px solid rgba(255,255,255,.08); padding-top: 6px; }
  .prog-note { font-size: 10px; color: #6f7488; line-height: 1.4; }

  .kwbox { display: flex; gap: 6px; }
  .kwbox input { flex: 1; min-width: 0; background: #1b1d29; border: 1px solid rgba(255,255,255,.1);
    color: #e8e8f0; border-radius: 8px; padding: 7px 9px; font: inherit; font-size: 12.5px; }
  .kwbox input:focus { outline: none; border-color: #ff5e86; }
  .kwlist { display: flex; flex-direction: column; gap: 2px; margin-top: 8px; }
  .kwitem { display: flex; align-items: center; gap: 8px; font-size: 12.5px; padding: 5px 6px;
    border-radius: 7px; }
  .kwitem:hover { background: #1b1d29; }
  .kwitem .t { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kwitem a, .kwitem .cp { color: #9aa0b4; cursor: pointer; text-decoration: none; font-size: 11px; }
  .kwitem a:hover, .kwitem .cp:hover { color: #ff5e86; }
  .foot { font-size: 10.5px; color: #6f7488; text-align: center; }
  `;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function gradeColor(grade) {
    return { A: "#2bd576", B: "#7ed957", C: "#ffce4d", D: "#ff9f43", E: "#ff5d5d" }[grade] || "#ffce4d";
  }

  // Register our bundled "Inter" font at the document level (once). @font-face
  // declared in the page document is visible inside our shadow DOMs too, so all
  // panels + the inline banner/pills pick it up by name. Needs fonts/ to be a
  // web_accessible_resource. Falls back to system fonts if it can't load.
  let fontInjected = false;
  function ensureFont() {
    if (fontInjected || document.getElementById("tiq-font")) { fontInjected = true; return; }
    fontInjected = true;
    try {
      const inter = chrome.runtime.getURL("fonts/inter-var.woff2");
      const dmsans = chrome.runtime.getURL("fonts/dm-sans.woff2");
      const s = document.createElement("style");
      s.id = "tiq-font";
      s.textContent =
        "@font-face{font-family:'Inter';font-style:normal;font-weight:100 900;" +
        "font-display:swap;src:url('" + inter + "') format('woff2');}" +
        "@font-face{font-family:'DM Sans';font-style:normal;font-weight:100 1000;" +
        "font-display:swap;src:url('" + dmsans + "') format('woff2');}";
      (document.head || document.documentElement).appendChild(s);
    } catch (e) {}
  }

  /* Find-or-create the host element + shadow root inside a container. */
  function ensureHost(container) {
    ensureFont();
    let host = container.querySelector(":scope > #tubeiq-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "tubeiq-host";
      host.style.cssText = "all:initial;display:block;";
      container.prepend(host);
    }
    let shadow = host.shadowRoot;
    if (!shadow) {
      shadow = host.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = CSS;
      shadow.appendChild(style);
      const wrap = document.createElement("div");
      wrap.className = "wrap";
      shadow.appendChild(wrap);
    }
    return shadow;
  }

  function header(title) {
    return `<div class="hd" data-tiq="head">
      <span>${LOGO}</span><span class="name">${esc(title)}</span>
      <span class="gear" data-tiq="gear" title="Settings">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="#fff"><path d="M12 8a4 4 0 100 8 4 4 0 000-8zm8.4 4c0-.5 0-1-.1-1.4l2-1.6-2-3.4-2.4 1a6.9 6.9 0 00-2.4-1.4l-.3-2.6H9.8l-.4 2.6c-.8.3-1.6.8-2.3 1.4l-2.5-1-2 3.4 2 1.6c0 .5-.1.9-.1 1.4s0 .9.1 1.4l-2 1.6 2 3.4 2.5-1c.7.6 1.5 1 2.3 1.4l.4 2.6h4.4l.3-2.6c.9-.4 1.7-.8 2.4-1.4l2.4 1 2-3.4-2-1.6c.1-.5.1-.9.1-1.4z"/></svg>
      </span>
      <span class="chev" data-tiq="chev" title="Collapse">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="#fff"><path d="M7 10l5 5 5-5z"/></svg>
      </span>
    </div>`;
  }

  function tile(v, k, accent) {
    return `<div class="tile ${accent ? "accent" : ""}"><div class="v">${v}</div><div class="k">${esc(k)}</div></div>`;
  }

  /* ---- watch page: interactive revenue estimator ---- */
  function rpmStr(n) { return n == null ? "—" : "$" + (n >= 10 ? Math.round(n) : n.toFixed(1)); }

  function revenueSection(m) {
    if (m.viewCount == null) return "";
    const sel = m.nicheOverride || ""; // "" = auto-detected
    const nicheOpts =
      `<option value="">Auto: ${esc((Est && Est.NICHE_LABEL[m.detectedNiche]) || "General")}</option>` +
      (Est ? Est.NICHES : []).map((k) =>
        `<option value="${esc(k)}"${k === sel ? " selected" : ""}>${esc(Est.NICHE_LABEL[k] || k)}</option>`).join("");
    const geoKeys = Est ? Object.keys(Est.GEO) : [];
    const geoOpts = geoKeys.map((k) =>
      `<option value="${esc(k)}"${k === (m.geo || "us") ? " selected" : ""}>${esc(Est.GEO[k].label)}</option>`).join("");
    return `
      <div class="rev">
        <div class="between" style="margin-bottom:1px">
          <div class="sec-title" style="margin:0">Estimated earnings</div>
          <span class="muted" style="font-size:10px">ad revenue only</span>
        </div>
        <div class="rev-val" data-tiq="rev-val">—</div>
        <div class="rev-ctrls">
          <select data-tiq="rev-niche" title="Content niche">${nicheOpts}</select>
          <select data-tiq="rev-geo" title="Where your audience mostly is">${geoOpts}</select>
        </div>
        <div class="muted" data-tiq="rev-fac" style="font-size:10.5px"></div>
        ${DRAFT_CHECK_AI ? '<button class="btn sm ghost" data-tiq="checkai">✦ Check with AI</button><div class="rev-ai" data-tiq="ai-result" hidden></div>' : ""}
      </div>`;
  }

  function computeRev(m, nicheVal, geoVal) {
    const niche = nicheVal || m.detectedNiche || "default";
    return Est.revenueRange(m.viewCount, niche, { geo: geoVal, lengthSeconds: m.lengthSeconds, month: m.publishMonth });
  }

  function buildAiPrompt(m, nicheVal, geoVal, rev) {
    const niche = (Est.NICHE_LABEL[nicheVal || m.detectedNiche]) || "General";
    const geo = (Est.GEO[geoVal] || Est.GEO.us).label;
    const range = rev.lo != null ? Est.moneyRange(rev.lo, rev.hi) : "unknown";
    return [
      "Estimate how much ad revenue this YouTube video likely earned, and explain your reasoning in plain language.",
      "",
      'Video: "' + (m.title || "") + '"',
      "Niche: " + niche,
      "Views: " + (m.viewCount != null ? m.viewCount.toLocaleString() : "unknown"),
      "Length: " + F.duration(m.lengthSeconds) + " (" + rev.length.label + ")",
      "Audience: " + geo,
      m.ageText || "",
      "",
      "My rough estimate (views × niche RPM, adjusted for audience country, video length, and season) is " + range + " — ad revenue only.",
      "",
      "Please: (1) sanity-check that range and say if it looks high or low; (2) give your own low / typical / high figure with the RPM you assumed; (3) name what would move it most (audience geography, sponsorships, ad density); (4) keep it clearly an estimate, not a real number.",
    ].join("\n");
  }

  // Casual, human phrasing — asking "what could the total revenue be?" reads as a
  // hypothetical estimate, so YouTube's AI answers with a low/high range. A blunt
  // "estimate the ad revenue in USD" instead reads as financial advice and gets
  // refused (esp. on finance videos). Short and natural, not a rigid checklist.
  function buildCheckPrompt(m) {
    const views = m.viewCount != null ? m.viewCount.toLocaleString() : "this many";
    return (
      "This video has about " + views + " views. Based on its niche and the length of the video, " +
      "what could the total revenue be?"
    );
  }

  function paintRev(wrap, m) {
    const nSel = wrap.querySelector('[data-tiq="rev-niche"]');
    const gSel = wrap.querySelector('[data-tiq="rev-geo"]');
    const valEl = wrap.querySelector('[data-tiq="rev-val"]');
    const facEl = wrap.querySelector('[data-tiq="rev-fac"]');
    if (!nSel || !gSel || !valEl) return;
    const rev = computeRev(m, nSel.value, gSel.value);
    valEl.textContent = rev.lo != null ? Est.moneyRange(rev.lo, rev.hi) : "—";
    const parts = ["RPM " + rpmStr(rev.effRpm[0]) + "–" + rpmStr(rev.effRpm[1]) + "/1k", rev.length.label];
    if (rev.season && rev.season.label !== "year-round") parts.push(rev.season.label);
    if (facEl) facEl.textContent = parts.join(" · ");
  }

  function wireRevenue(wrap, m, handlers) {
    const nSel = wrap.querySelector('[data-tiq="rev-niche"]');
    const gSel = wrap.querySelector('[data-tiq="rev-geo"]');
    if (!nSel || !gSel || !Est) return;
    paintRev(wrap, m);
    const onChange = (e) => {
      e.stopPropagation();
      paintRev(wrap, m);
      // Only audience geography is a persisted global preference; the niche pick is
      // a transient per-video override (resets to auto-detect on the next video).
      if (handlers.onEstPrefs) handlers.onEstPrefs({ audienceGeo: gSel.value });
    };
    nSel.addEventListener("change", onChange);
    gSel.addEventListener("change", onChange);

    if (!DRAFT_CHECK_AI) return; // "Check with AI" parked as a draft
    const ai = wrap.querySelector('[data-tiq="checkai"]');
    const aiOut = wrap.querySelector('[data-tiq="ai-result"]');
    if (ai) ai.addEventListener("click", async (e) => {
      e.stopPropagation();
      const label = ai.textContent;
      ai.disabled = true; ai.textContent = "Asking YouTube AI…";
      if (aiOut) { aiOut.hidden = false; aiOut.textContent = "Asking YouTube’s AI… (can take up to a minute)"; }
      let res = null;
      try { res = handlers.onCheckAI ? await handlers.onCheckAI(buildCheckPrompt(m)) : null; } catch (e2) {}
      ai.disabled = false; ai.textContent = label;
      if (res && res.ok && res.answer) {
        // Show the AI's own answer (it includes a low/high revenue range).
        if (aiOut) { aiOut.hidden = false; aiOut.textContent = res.answer; }
      } else {
        // Ask unavailable/failed → fall back to the copy-prompt + open-Claude handoff.
        if (aiOut) { aiOut.hidden = true; aiOut.textContent = ""; }
        const rev = computeRev(m, nSel.value, gSel.value);
        if (handlers.onExplainAI) handlers.onExplainAI(buildAiPrompt(m, nSel.value, gSel.value, rev), ai);
      }
    });
  }

  function fmtDay(iso) {
    const p = (iso || "").split("-");
    if (p.length !== 3) return iso || "";
    const mo = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][(+p[1]) - 1] || "";
    return mo + " " + (+p[2]);
  }
  // Hoverable cumulative-views chart. `days[i-1]` is the per-day {label, gain} that
  // produced series point i; we bake a ready-to-show tooltip string per point and
  // stash the point list (x%, y%, text) on data-pts for wireProgress() to read.
  function progChart(series, days, perView, estimated) {
    if (!series || series.length < 2) return "";
    const W = 300, H = 44, pad = 4;
    const min = Math.min.apply(null, series), max = Math.max.apply(null, series), range = max - min || 1;
    const step = (W - pad * 2) / (series.length - 1);
    const xy = series.map((v, i) => ({ x: pad + i * step, y: H - pad - ((v - min) / range) * (H - pad * 2) }));
    const poly = xy.map((p) => Math.round(p.x) + "," + Math.round(p.y)).join(" ");
    const dash = estimated ? ' stroke-dasharray="5 4"' : "";
    const pre = estimated ? "~" : "+";
    const pts = [];
    for (let i = 1; i < series.length; i++) {
      const day = days[i - 1];
      const rev = perView != null ? " · ~" + Est.money(day.gain * perView) : "";
      pts.push({ x: +((xy[i].x / W) * 100).toFixed(2), y: +((xy[i].y / H) * 100).toFixed(2), t: day.label + " · " + pre + F.abbrev(day.gain) + " views" + rev });
    }
    return (
      `<div class="prog-chart-wrap" data-pts='${JSON.stringify(pts)}'>` +
      `<svg class="prog-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${poly}" fill="none" stroke="#4ae08a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${dash}/></svg>` +
      `<div class="prog-cursor"></div><div class="prog-dot"></div><div class="prog-tip"></div></div>`
    );
  }
  function wireProgress(wrap) {
    const cw = wrap.querySelector(".prog-chart-wrap");
    if (!cw) return;
    let pts; try { pts = JSON.parse(cw.dataset.pts || "[]"); } catch (e) { pts = []; }
    if (!pts.length) return;
    const svg = cw.querySelector(".prog-chart"), dot = cw.querySelector(".prog-dot"), cur = cw.querySelector(".prog-cursor"), tip = cw.querySelector(".prog-tip");
    const show = (e) => {
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      let frac = (e.clientX - r.left) / r.width;
      frac = Math.max(0, Math.min(1, frac));
      let best = 0, bd = Infinity;
      for (let i = 0; i < pts.length; i++) { const d = Math.abs(pts[i].x / 100 - frac); if (d < bd) { bd = d; best = i; } }
      const p = pts[best];
      dot.style.left = p.x + "%"; dot.style.top = p.y + "%"; dot.style.display = "block";
      cur.style.left = p.x + "%"; cur.style.display = "block";
      tip.style.left = p.x + "%"; tip.style.top = p.y + "%"; tip.textContent = p.t; tip.style.display = "block";
    };
    const hide = () => { dot.style.display = "none"; cur.style.display = "none"; tip.style.display = "none"; };
    cw.addEventListener("mousemove", show);
    cw.addEventListener("mouseleave", hide);
  }
  // Model an estimated since-upload daily-views trajectory from the total + age
  // (YouTube hides real per-day history). Decelerating curve — most views early.
  // Returns null when the video is too new for a daily chart (<2 days old).
  function daysAgoLabel(n) {
    if (n <= 0) return "today";
    const d = new Date(Date.now() - n * 86400000);
    return ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()] + " " + d.getDate();
  }
  function estimateCurve(total, ageMs) {
    const ageDays = ageMs / 86400000;
    if (!(total > 0) || !(ageDays >= 2)) return null;
    const n = Math.max(2, Math.min(14, Math.round(ageDays)));
    const k = 3, denom = 1 - Math.exp(-k);
    const cum = (d) => Math.round((total * (1 - Math.exp((-k * d) / ageDays))) / denom);
    const series = [];
    for (let i = 0; i <= n; i++) series.push(cum(ageDays - (n - i))); // last n days, cumulative
    const days = [];
    for (let i = 1; i < series.length; i++) days.push({ label: daysAgoLabel(n - i), gain: Math.max(0, series[i] - series[i - 1]) });
    return { series, days };
  }

  // Day-by-day views (+ estimated daily earnings) for this video, tracked from the
  // first time it was opened. YouTube doesn't expose pre-tracking days or per-video
  // subscriber gains, so we're honest about what this is.
  function dailyProgressSection(m) {
    const hist = (m.history || []).filter((p) => p && p.v != null);
    const effMid = m.est && m.est.effRpm ? (m.est.effRpm[0] + m.est.effRpm[1]) / 2 : null;
    const perView = effMid != null ? effMid / 1000 : null;
    const totalViews = hist.length ? hist[hist.length - 1].v : m.viewCount;
    const totalRev = perView != null && totalViews != null ? Est.money(totalViews * perView) : "—";

    // Prefer REAL measured day-over-day gains once we have ≥2 snapshots; otherwise
    // show an ESTIMATED trajectory (dashed) modeled from the total + age.
    let series = null, days = null, estimated = false;
    if (hist.length >= 2) {
      series = hist.map((p) => p.v);
      days = [];
      for (let j = 0; j < hist.length - 1; j++) days.push({ label: fmtDay(hist[j + 1].d), gain: Math.max(0, hist[j + 1].v - hist[j].v) });
    } else if (totalViews != null && m.publishDate) {
      const c = estimateCurve(totalViews, Date.now() - new Date(m.publishDate).getTime());
      if (c) { series = c.series; days = c.days; estimated = true; }
    }

    let body;
    if (series && series.length >= 2) {
      const pre = estimated ? "~" : "+";
      const rows = days.slice(-7).reverse();
      body = progChart(series, days, perView, estimated) +
        `<div class="prog-rows">` +
        rows.map((x) =>
          `<div class="prog-row"><span class="d">${esc(x.label)}</span><span class="g">${pre}${F.abbrev(x.gain)} views</span><span class="r">${perView != null ? "~" + Est.money(x.gain * perView) : ""}</span></div>`).join("") +
        `</div>`;
    } else {
      const fresh = m.publishDate && Date.now() - new Date(m.publishDate).getTime() < 2 * 86400000;
      body = `<div class="muted" style="font-size:11.5px">${
        fresh
          ? "Too new for a daily chart — gaining " + (m.vph != null ? F.abbrev(m.vph) + "/hr" : "fast") + " right now. Revisit over the next days and the chart fills in."
          : "Tracking started today — revisit over the next days for the daily chart."
      }</div>`;
    }

    return `
      <div class="prog">
        <div class="between"><div class="sec-title" style="margin:0">Daily progress</div>
          <span class="muted" style="font-size:10px">${estimated ? "estimated · refines as you revisit" : "measured since first view"}</span></div>
        ${body}
        <div class="prog-total"><span>Total</span><span>${totalViews != null ? F.abbrev(totalViews) : "—"} views · ${totalRev} est.</span></div>
        <div class="prog-note">${
          estimated
            ? "Estimated trajectory modeled from total views + age — YouTube doesn't publish real day-by-day history, so this is a projection that becomes measured as you revisit. Per-video subscriber gains are private to the creator."
            : "Measured from when you first opened this video — YouTube doesn't publish pre-tracking days. Per-video subscriber gains are private to the creator."
        }</div>
      </div>`;
  }

  /* ---- watch page ---- */
  function renderWatch(shadow, m, handlers) {
    const wrap = shadow.querySelector(".wrap");
    const seo = m.seo;
    const tagsHtml = m.keywords && m.keywords.length
      ? m.keywords.map((t) => `<span class="chip">${esc(t)}</span>`).join("")
      : `<span class="muted">No public tags on this video.</span>`;
    const kwHtml = (seo.keywords || []).map((k) => `<span class="chip kw">${esc(k.word)}</span>`).join("");
    // Only surface metadata items that actually need attention (hide the passing ones).
    const issues = (seo.checks || []).filter((c) => c.status === "warn" || c.status === "bad");
    const outlierTile = m.outlier && m.outlier.label && m.outlier.label !== "—"
      ? `<div class="tile" style="border-color:${m.outlier.color}66"><div class="v" style="color:${m.outlier.color}">${esc(m.outlier.label)}</div><div class="k">Outlier vs channel</div></div>`
      : "";

    wrap.innerHTML = `
      ${header("TubeIQ")}
      <div class="body">
        <div class="row" style="gap:8px">
          <button class="btn sm ghost" data-tiq="thumb">⤓ Thumbnail</button>
          <button class="btn sm ghost" data-tiq="transcript">Copy transcript</button>
        </div>

        ${m.uploadedAt ? `<div class="muted" style="font-size:12.5px">Uploaded <b style="color:#f1f1f1;font-weight:600">${esc(m.uploadedAt)}</b> <span style="opacity:.6">(your time)</span></div>` : ""}

        <div class="grid mini">
          ${tile(m.vph != null ? F.abbrev(m.vph) + "/h" : "—", "Views / hour", true)}
          ${outlierTile}
        </div>

        ${revenueSection(m)}

        ${dailyProgressSection(m)}

        <div>
          <div class="between"><div class="sec-title">${issues.length ? "Metadata to fix (" + issues.length + ")" : "Metadata"}</div>
            <div class="muted">${esc(m.ageText || "")}</div></div>
          ${issues.length
            ? `<div class="checks">${issues.map((c) => `<div class="check"><span class="dot ${c.status}"></span>
                <span><span class="l">${esc(c.label)}</span> — <span class="d">${esc(c.detail)}</span></span></div>`).join("")}</div>`
            : `<div class="muted" style="font-size:12px"><span class="dot good" style="display:inline-block"></span> All metadata checks pass.</div>`}
        </div>

        <div>
          <div class="between"><div class="sec-title">Tags (${(m.keywords || []).length})</div>
            <button class="btn sm ghost" data-tiq="copytags">Copy tags</button></div>
          <div class="chips">${tagsHtml}</div>
        </div>

        ${kwHtml ? `<div><div class="sec-title">Top keywords</div><div class="chips">${kwHtml}</div></div>` : ""}

        <div class="foot">TubeIQ • on-page data${m.apiUsed ? " + YouTube API" : ""}</div>
      </div>`;

    wireCommon(shadow, wrap, handlers);
    const copy = wrap.querySelector('[data-tiq="copytags"]');
    if (copy) copy.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onCopyTags && handlers.onCopyTags(m.keywords || [], copy);
    });
    const thumb = wrap.querySelector('[data-tiq="thumb"]');
    if (thumb) thumb.addEventListener("click", (e) => { e.stopPropagation(); handlers.onThumb && handlers.onThumb(m.videoId, thumb); });
    const tr = wrap.querySelector('[data-tiq="transcript"]');
    if (tr) tr.addEventListener("click", (e) => { e.stopPropagation(); handlers.onTranscript && handlers.onTranscript(tr); });
    wireRevenue(wrap, m, handlers);
    wireProgress(wrap);
  }

  /* ---- channel page ---- */
  function renderChannel(shadow, m, handlers) {
    const wrap = shadow.querySelector(".wrap");
    const mon = m.monetization;
    const monColor = mon
      ? { likely: "#2bd576", possible: "#ffce4d", unlikely: "#ff9f43", unknown: "#9aa0b4" }[mon.status]
      : "#9aa0b4";
    const deltaLine =
      m.delta7 != null || m.delta30 != null
        ? `Views gained: ${m.delta7 != null ? "+" + F.abbrev(m.delta7) + " (7d)" : ""}${
            m.delta30 != null ? " · +" + F.abbrev(m.delta30) + " (30d)" : ""
          }`
        : "Revisit over days and TubeIQ tracks this channel's view growth.";

    wrap.innerHTML = `
      ${header("TubeIQ · Channel")}
      <div class="body">
        <div class="grid">
          ${tile(F.abbrev(m.subs), "Subscribers", true)}
          ${tile(F.abbrev(m.videoCount), "Videos")}
          ${tile(m.recentAvg != null ? F.abbrev(m.recentAvg) : "—", "Avg views (recent)", true)}
          ${tile(m.totalViews != null ? F.abbrev(m.totalViews) : "—", "Total views")}
          ${tile(m.avgLength != null ? F.duration(m.avgLength) : "—", "Avg length")}
          ${tile(m.freq != null ? m.freq.toFixed(1) + "/wk" : "—", "Upload rate")}
        </div>

        <div class="between">
          <div><span class="dot ${mon && mon.status === "likely" ? "good" : mon && mon.status === "unknown" ? "" : "warn"}" style="background:${monColor}"></span>
            <b style="font-size:12.5px">${mon ? esc(mon.label) : "Monetization —"}</b></div>
          <div class="muted">${m.revenue ? esc(m.revenue) + "/mo est." : ""}</div>
        </div>
        ${mon && mon.reasons && mon.reasons.length ? `<div class="muted" style="margin-top:-6px">${esc("signals: " + mon.reasons.join(", "))}</div>` : ""}
        <div class="muted">${esc(deltaLine)}</div>

        <div>
          <div class="sec-title">Channel export → AI</div>
          <div class="muted" style="margin-bottom:6px">One file (metadata + every video) to drop into Claude.</div>
          <label class="row" style="gap:6px;font-size:12px;color:#d7d9e6"><input type="checkbox" data-tiq="tr"> include transcripts (slower, best-effort)</label>
          <div class="row" style="gap:8px;margin-top:8px">
            <button class="btn sm" data-tiq="export">⤓ Export for AI</button>
            <span class="muted" data-tiq="expstatus"></span>
          </div>
        </div>

        ${m.joinDate ? `<div class="muted">Joined ${esc(m.joinDate)}${m.country ? " · " + esc(m.country) : ""}</div>` : ""}
        <div class="foot">TubeIQ • on-page data${m.apiUsed ? " + YouTube API" : ""}</div>
      </div>`;
    wireCommon(shadow, wrap, handlers);
    const exp = wrap.querySelector('[data-tiq="export"]');
    const status = wrap.querySelector('[data-tiq="expstatus"]');
    const trBox = wrap.querySelector('[data-tiq="tr"]');
    if (exp) exp.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onExport && handlers.onExport({ includeTranscripts: !!(trBox && trBox.checked) }, (msg) => { if (status) status.textContent = msg; });
    });
  }

  /* ---- search page (keyword research) ---- */
  function renderSearch(shadow, m, handlers) {
    const wrap = shadow.querySelector(".wrap");
    wrap.innerHTML = `
      ${header("TubeIQ · Keywords")}
      <div class="body">
        <div class="grid">
          ${tile(esc(String(m.wordCount)), "Words")}
          ${tile(esc(String(m.charCount)), "Characters")}
        </div>
        <div>
          <div class="sec-title">Keyword research</div>
          <div class="kwbox">
            <input data-tiq="kwinput" type="text" placeholder="Seed keyword…" value="${esc(m.query || "")}">
            <button class="btn sm" data-tiq="kwgo">Search</button>
          </div>
          <div class="kwlist" data-tiq="kwlist">
            ${m.query ? `<div class="muted">Press Search for "${esc(m.query)}" suggestions.</div>` : ""}
          </div>
        </div>
        <div class="foot">TubeIQ • YouTube autocomplete</div>
      </div>`;
    wireCommon(shadow, wrap, handlers);
    const input = wrap.querySelector('[data-tiq="kwinput"]');
    const go = wrap.querySelector('[data-tiq="kwgo"]');
    const fire = (e) => { e && e.stopPropagation(); handlers.onKeyword && handlers.onKeyword(input.value.trim()); };
    go.addEventListener("click", fire);
    // Keep keystrokes from reaching YouTube's global single-key shortcuts
    // ('/', k, j, l, f, digits…) while typing in our field.
    ["keydown", "keyup", "keypress"].forEach((t) => input.addEventListener(t, (e) => e.stopPropagation()));
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") fire(e); });
  }

  /* Replace just the suggestion list (keeps the input focused). */
  function renderSuggestions(shadow, query, suggestions, handlers) {
    const list = shadow.querySelector('[data-tiq="kwlist"]');
    if (!list) return;
    if (!suggestions || !suggestions.length) {
      list.innerHTML = `<div class="muted">No suggestions for "${esc(query)}".</div>`;
      return;
    }
    list.innerHTML = suggestions
      .map((s) => {
        const u = "https://www.youtube.com/results?search_query=" + encodeURIComponent(s);
        return `<div class="kwitem"><span class="t">${esc(s)}</span>
          <span class="cp" data-q="${esc(s)}">copy</span>
          <a href="${u}" target="_blank" rel="noopener">open ↗</a></div>`;
      })
      .join("");
    list.querySelectorAll(".cp").forEach((el) =>
      el.addEventListener("click", () => handlers.onCopyText && handlers.onCopyText(el.dataset.q, el))
    );
  }

  function wireCommon(shadow, wrap, handlers) {
    const head = wrap.querySelector('[data-tiq="head"]');
    const gear = wrap.querySelector('[data-tiq="gear"]');
    if (handlers && handlers.collapsed) wrap.classList.add("collapsed");
    if (head) head.addEventListener("click", (e) => {
      e.stopPropagation();
      wrap.classList.toggle("collapsed");
      handlers.onToggle && handlers.onToggle(wrap.classList.contains("collapsed"));
    });
    if (gear) gear.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onOptions && handlers.onOptions();
    });
  }

  function flash(btn, text) {
    if (!btn) return;
    // Capture the real label once, so rapid re-clicks don't freeze a transient one.
    if (!("tiqLabel" in btn.dataset)) btn.dataset.tiqLabel = btn.textContent;
    if (btn._tiqTimer) clearTimeout(btn._tiqTimer);
    btn.textContent = text;
    btn._tiqTimer = setTimeout(() => {
      btn.textContent = btn.dataset.tiqLabel;
      delete btn.dataset.tiqLabel;
      btn._tiqTimer = null;
    }, 1300);
  }

  root.TIQUI = { ensureHost, ensureFont, renderWatch, renderChannel, renderSearch, renderSuggestions, flash };
})(typeof globalThis !== "undefined" ? globalThis : window);
