/* TubeIQ — popup logic. Reuses TIQFormat (loaded via popup.html). */
(function () {
  "use strict";
  const F = globalThis.TIQFormat;
  const $ = (s) => document.querySelector(s);

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }
  function gradeColor(g) {
    return { A: "#2bd576", B: "#7ed957", C: "#ffce4d", D: "#ff9f43", E: "#ff5d5d" }[g] || "#ffce4d";
  }
  function bg(msg) {
    return new Promise((res) => chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r); }));
  }
  function tile(v, k) {
    return `<div class="tile"><div class="v">${v}</div><div class="k">${esc(k)}</div></div>`;
  }

  /* ---- current page context ---- */
  async function loadContext() {
    const box = $("#context");
    let tab;
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch (e) {}
    if (!tab || !/^https:\/\/(www|m)\.youtube\.com\//.test(tab.url || "")) {
      box.innerHTML = `<div class="muted">Open a YouTube video, channel, or search to see stats here. Keyword research works anywhere.</div>`;
      return;
    }
    let resp;
    try {
      resp = await chrome.tabs.sendMessage(tab.id, { type: "getCurrentData" });
    } catch (e) {}
    const data = resp && resp.data;
    if (!data || !data.model) {
      box.innerHTML = `<div class="muted">No data yet — make sure a video/channel page is fully loaded, then reopen.</div>`;
      return;
    }
    const m = data.model;
    if (data.route === "watch" || data.route === "shorts") {
      const seo = m.seo || { score: 0, grade: "E" };
      box.innerHTML = `
        <div class="sec-title">This video</div>
        <div class="scoreRow">
          <div class="gauge" style="--p:${seo.score};--c:${gradeColor(seo.grade)}">
            <div class="in"><b>${seo.score}</b><span>/100</span></div>
          </div>
          <div><span class="grade" style="background:${gradeColor(seo.grade)}">${seo.grade}</span>
            <span class="muted">SEO score</span>
            <div class="ttl">${esc(m.title || "")}</div></div>
        </div>
        <div class="grid">
          ${tile(F.abbrev(m.viewCount), "Views")}
          ${tile(F.abbrev(m.likes), "Likes")}
          ${tile(m.engagement != null ? F.pct(m.engagement, 1) : "—", "Engage")}
          ${tile(m.vph != null ? F.abbrev(m.vph) + "/h" : "—", "Views/hr")}
          ${tile(m.comments != null ? F.abbrev(m.comments) : "—", "Comments")}
          ${tile((m.keywords || []).length, "Tags")}
        </div>`;
    } else if (data.route === "channel") {
      box.innerHTML = `
        <div class="sec-title">This channel${m.name ? " · " + esc(m.name) : ""}</div>
        <div class="grid">
          ${tile(F.abbrev(m.subs), "Subs")}
          ${tile(F.abbrev(m.videoCount), "Videos")}
          ${tile(m.recentAvg != null ? F.abbrev(m.recentAvg) : (m.totalViews != null ? F.abbrev(m.totalViews) : "—"), "Avg views")}
        </div>`;
    } else {
      box.innerHTML = `<div class="muted">On YouTube search — use keyword research below.</div>`;
      if (m.query) $("#kwinput").value = m.query;
    }
  }

  /* ---- keyword research ---- */
  async function runKeyword() {
    const q = $("#kwinput").value.trim();
    const list = $("#kwlist");
    if (!q) { list.innerHTML = ""; return; }
    list.innerHTML = `<div class="muted">Searching…</div>`;
    const r = await bg({ type: "suggest", q });
    const items = (r && r.ok && r.suggestions) || [];
    if (!items.length) { list.innerHTML = `<div class="muted">No suggestions.</div>`; return; }
    list.innerHTML = items
      .map((s) => {
        const u = "https://www.youtube.com/results?search_query=" + encodeURIComponent(s);
        return `<div class="kwitem"><span class="t">${esc(s)}</span>
          <span class="cp" data-q="${esc(s)}">copy</span>
          <a href="${u}" target="_blank" rel="noopener">open ↗</a></div>`;
      })
      .join("");
    list.querySelectorAll(".cp").forEach((el) =>
      el.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(el.dataset.q); } catch (e) {}
        if (!("tiqLabel" in el.dataset)) el.dataset.tiqLabel = el.textContent;
        if (el._tiqTimer) clearTimeout(el._tiqTimer);
        el.textContent = "copied";
        el._tiqTimer = setTimeout(() => { el.textContent = el.dataset.tiqLabel; delete el.dataset.tiqLabel; el._tiqTimer = null; }, 1000);
      })
    );
  }

  /* ---- toggles ---- */
  function initToggles() {
    const boxes = document.querySelectorAll(".tog input[data-key]");
    const keys = {};
    boxes.forEach((b) => (keys[b.dataset.key] = true));
    chrome.storage.sync.get(keys, (s) => {
      boxes.forEach((b) => (b.checked = s[b.dataset.key] !== false));
    });
    boxes.forEach((b) =>
      b.addEventListener("change", () => chrome.storage.sync.set({ [b.dataset.key]: b.checked }))
    );
  }

  /* ---- boot ---- */
  $("#kwgo").addEventListener("click", runKeyword);
  $("#kwinput").addEventListener("keydown", (e) => { if (e.key === "Enter") runKeyword(); });
  $("#gear").addEventListener("click", () => chrome.runtime.openOptionsPage());
  $("#options").addEventListener("click", (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
  initToggles();
  loadContext();
})();
