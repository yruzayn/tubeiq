/* TubeIQ — native inline injections (globalThis.TIQInline):
   - NexLev-style monetization pill right next to the channel's Subscribe button
   - vidIQ-style VPH (+ outlier) chip under the video title
   These render into YouTube's own UI rather than a floating box. */
(function (root) {
  "use strict";
  const F = root.TIQFormat;

  function chip(text, bg, title) {
    const s = document.createElement("span");
    s.textContent = text;
    if (title) s.title = title;
    s.style.cssText =
      "display:inline-flex;align-items:center;gap:4px;padding:7px 12px;border-radius:18px;" +
      "font:700 13px/1 Inter,system-ui,sans-serif;color:#fff;background:" + bg +
      ";white-space:nowrap;vertical-align:middle;";
    return s;
  }

  const MON = {
    yes: { c: "#25C85A", bg: "transparent", bd: "#25C85A", icon: "💰" },
    no: { c: "#DE3730", bg: "transparent", bd: "#DE3730", icon: "" },
    checking: { c: "#9aa0b4", bg: "rgba(255,255,255,.06)", bd: "rgba(255,255,255,.18)", icon: "" },
    unknown: { c: "#9aa0b4", bg: "rgba(255,255,255,.06)", bd: "rgba(255,255,255,.18)", icon: "" },
  };

  /* ---- channel: monetization pill beside Subscribe (NexLev-style) ---- */
  function setChannelMonetization(v) {
    if (!v) return;
    const sub = document.querySelector(
      "yt-subscribe-button-view-model, ytd-subscribe-button-renderer, #subscribe-button button, #subscribe-button"
    );
    if (!sub) return;
    // Insert as a sibling of the Subscribe *action slot* inside the flex row, so it
    // sits inline beside Subscribe (inserting after the button lands inside its block).
    const target = sub.closest(".ytFlexibleActionsViewModelAction") || sub;
    let pill = document.getElementById("tiq-mon-pill");
    if (!pill) { pill = document.createElement("span"); pill.id = "tiq-mon-pill"; }
    if (!pill.isConnected || pill.previousElementSibling !== target) target.insertAdjacentElement("afterend", pill);
    const m = MON[v.status] || MON.no;
    pill.textContent = (m.icon ? m.icon + " " : "") + v.label;
    pill.title = v.reasons && v.reasons.length ? "Signals: " + v.reasons.join(", ") : "TubeIQ monetization estimate";
    pill.style.cssText =
      "display:inline-flex;align-items:center;gap:5px;height:36px;margin-left:8px;padding:0 15px;box-sizing:border-box;" +
      "border-radius:18px;font:600 14px Inter,system-ui,sans-serif;white-space:nowrap;align-self:center;" +
      "color:" + m.c + ";background:" + m.bg + ";border:1px solid " + m.bd + ";";
  }

  /* ---- watch: VPH (+ outlier) chip under the title (vidIQ-style) ---- */
  function setWatchStats(m) {
    const anchor =
      document.querySelector("ytd-watch-metadata #title") ||
      document.querySelector("ytd-watch-metadata h1") ||
      document.querySelector("#title.ytd-watch-metadata");
    const parts = [];
    if (m.vph != null) parts.push([F.abbrev(m.vph) + "/hr", "#c0265a", "⚡", "views per hour since publish"]);
    if (m.vpd != null) parts.push([F.abbrev(m.vpd) + "/day", "#6a3da8", "📈", "views per day"]);
    if (m.outlier && m.outlier.label && m.outlier.label !== "—")
      parts.push([m.outlier.label, m.outlier.color, "🔥", "outlier vs the channel's median"]);

    let row = document.getElementById("tiq-watch-stats");
    if (!parts.length || !anchor) { if (row) row.remove(); return; }
    if (!row) {
      row = document.createElement("div");
      row.id = "tiq-watch-stats";
      row.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 2px;";
      anchor.insertAdjacentElement("afterend", row);
    } else if (!row.isConnected) {
      anchor.insertAdjacentElement("afterend", row);
    }
    row.innerHTML = "";
    parts.forEach(([t, c, i, title]) => row.appendChild(chip(i + " " + t, c, title)));
  }

  /* ---- channel: compact stats card with show/hide (vidIQ-style) ---- */
  let bannerCollapsed = false, bannerLoaded = false;
  function loadCollapse() {
    try { chrome.storage.local.get({ tiq_banner_collapsed: false }, (s) => { bannerCollapsed = !!(s && s.tiq_banner_collapsed); bannerLoaded = true; }); }
    catch (e) { bannerLoaded = true; }
  }
  loadCollapse();

  // Font + weights mirror vidIQ: YouTube's own Roboto, light-weight values, muted
  // labels, subtle translucent tiles, a soft-green delta pill.
  const BANNER_CSS =
    ":host{all:initial}*{box-sizing:border-box}" +
    ".card{font-family:'DM Sans','Inter',sans-serif;background:#000;border:1px solid rgba(255,255,255,.10);" +
    "border-radius:13px;margin:10px 0 16px;padding:3px 9px 9px;color:#f1f1f1}" +
    ".hdr{display:flex;align-items:center;gap:7px;padding:6px 6px 7px;cursor:pointer;user-select:none}" +
    ".hdr .ttl{flex:1;display:flex;align-items:center;gap:7px;font-size:13.5px;font-weight:500;color:#fff}" +
    ".hdr .ttl b{font-weight:600}" +
    ".hdr .chev{opacity:.6;transition:transform .22s ease}" +
    ".card.collapsed .chev{transform:rotate(180deg)}" +
    ".card.collapsed .tiles{max-height:0;opacity:0;margin-top:-7px}" +
    ".tiles{display:flex;gap:7px;flex-wrap:wrap;align-items:stretch;overflow:hidden;max-height:260px;opacity:1;margin-top:0;transition:max-height .28s ease,opacity .2s ease,margin-top .28s ease}" +
    ".tile{flex:1 1 145px;min-width:145px;background:#161616;border:1px solid rgba(255,255,255,.07);border-radius:9px;padding:8px 11px;display:flex;flex-direction:column;justify-content:center}" +
    ".lbl{font-size:11px;font-weight:400;color:#9a9aa0;margin-bottom:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}" +
    ".val{font-size:18px;font-weight:400;line-height:1;display:flex;align-items:baseline;gap:6px;white-space:nowrap}" +
    ".val .u{font-size:12px;color:#9a9aa0;font-weight:400}" +
    ".pct{font-size:11.5px;font-weight:500;padding:2px 7px;border-radius:7px;background:rgba(46,200,90,.13);color:#3ad07f;align-self:center}" +
    ".tag{font-size:11.5px;font-weight:400;padding:2px 8px;border-radius:7px;background:rgba(255,255,255,.08);color:#cfcfd6;align-self:center}";
  const LOGO =
    '<svg viewBox="0 0 24 24" width="14" height="14"><rect x="2" y="13" width="3.4" height="7" rx="1" fill="#ff3b73"/>' +
    '<rect x="7" y="9" width="3.4" height="11" rx="1" fill="#c23bd0"/><rect x="12" y="5" width="3.4" height="15" rx="1" fill="#b21bd0"/>' +
    '<path d="M16.5 4.5 L22 8 L16.5 11.5 Z" fill="#ff3b73"/></svg>';
  const CHEV =
    '<svg class="chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"><path d="M6 15l6-6 6 6"/></svg>';

  function tile(lbl, valHtml, pct, tag) {
    let v = "<span>" + valHtml + "</span>";
    if (pct != null) v += '<span class="pct">+' + pct + "%</span>";
    if (tag) v += '<span class="tag">' + tag + "</span>";
    return '<div class="tile"><div class="lbl">' + lbl + '</div><div class="val">' + v + "</div></div>";
  }
  // vidIQ shows subs as a 2-sig "1.67K" and views-gained in full ("+85,843").
  const kFmt = (n) => n == null ? "—" : n >= 1e6 ? (n / 1e6).toFixed(2).replace(/\.?0+$/, "") + "M" : n >= 1e3 ? (n / 1e3).toFixed(2).replace(/\.?0+$/, "") + "K" : String(Math.round(n));
  const commas = (n) => (n == null ? "—" : Math.round(n).toLocaleString("en-US"));

  function bannerHTML(m) {
    const lenMin = m.avgLength != null ? (m.avgLength / 60).toFixed(1) + ' <span class="u">minutes</span>' : "—";
    const freqN = m.freq != null ? (m.freq >= 1 ? Math.round(m.freq) : m.freq.toFixed(1)) : "0";
    const freq = "~" + freqN + ' <span class="u">uploads per week</span>';
    // "Views gained" — backend (accurate, full number) first, then local, then "Coming soon".
    let gainLbl = "Views gained (7 days)", gained, gainPct = null;
    if (m.viewsGained != null) {
      gained = "+" + commas(m.viewsGained);
      gainLbl = "Views gained (" + (m.viewsGainedDays && m.viewsGainedDays < 6.5 ? "last " + Math.round(m.viewsGainedDays) + "d" : "7 days") + ")";
      if (m.totalViews) gainPct = (m.viewsGained / Math.max(1, m.totalViews - m.viewsGained) * 100).toFixed(m.viewsGained / m.totalViews >= 1 ? 0 : 2);
    } else if (m.delta7 != null) {
      gained = "+" + commas(m.delta7); gainPct = m.viewsPct;
    } else if (m.viewsComingSoon) {
      gained = '<span style="opacity:.55;font-weight:400;font-size:16px">Coming soon</span>';
    } else {
      gained = "—";
    }
    return (
      '<div class="hdr"><span class="ttl">' + LOGO + "<b>TubeIQ</b> Quick channel stats</span>" + CHEV + "</div>" +
      '<div class="tiles">' +
        tile(gainLbl, gained, gainPct, null) +
        tile("Subscribers", kFmt(m.subs), m.subsPct, null) +
        tile("Est. monthly earnings", m.revenue || "—", null, null) +
        tile("Avg. video length", lenMin, null, null) +
        tile("Upload frequency", freq, null, null) +
      "</div>"
    );
  }

  function tabsEl() {
    return document.querySelector("tp-yt-paper-tabs#tabs") || document.querySelector("yt-tabs-view-model") || document.querySelector("[role=tablist]");
  }
  // Match the banner's width to the channel tabs' inset (they use a fixed margin),
  // computed live so it stays aligned across window sizes.
  function alignAboveTabs(host) {
    const t = tabsEl();
    if (!t || !host.parentElement) return;
    const cb = host.parentElement.getBoundingClientRect();
    const tb = t.getBoundingClientRect();
    if (!tb.width) return;
    host.style.marginLeft = Math.max(0, Math.round(tb.left - cb.left)) + "px";
    host.style.marginRight = Math.max(0, Math.round(cb.right - tb.right)) + "px";
  }
  let bannerResizeWired = false;

  function setChannelBanner(m) {
    if (!m) return;
    let host = document.getElementById("tiq-channel-banner");
    if (!host || !host.isConnected) {
      host = document.createElement("div");
      host.id = "tiq-channel-banner";
      host.attachShadow({ mode: "open" });
      // Prefer ABOVE the channel tabs (Home/Videos/Shorts), like vidIQ. The tabs
      // row is full-width, so width:auto + computed margins inset us to match.
      const t = tabsEl();
      const tabsRow = t && t.closest("tp-yt-app-toolbar");
      if (tabsRow && tabsRow.parentElement) {
        host.style.cssText = "display:block;width:auto;";
        host.dataset.aboveTabs = "1";
        tabsRow.parentElement.insertBefore(host, tabsRow);
      } else {
        // Fallback: top of the content column (below tabs, still grid-aligned).
        const col =
          document.querySelector("ytd-two-column-browse-results-renderer #primary") ||
          document.querySelector("ytd-two-column-browse-results-renderer") ||
          document.querySelector("ytd-rich-grid-renderer");
        if (!col) return;
        host.style.cssText = "display:block;width:100%;";
        host.dataset.aboveTabs = "0";
        col.insertBefore(host, col.firstChild);
      }
    }
    if (host.dataset.aboveTabs === "1") alignAboveTabs(host);
    if (!bannerResizeWired) {
      bannerResizeWired = true;
      let rt = null;
      window.addEventListener("resize", () => {
        clearTimeout(rt);
        rt = setTimeout(() => {
          const h = document.getElementById("tiq-channel-banner");
          if (h && h.dataset.aboveTabs === "1") alignAboveTabs(h);
        }, 200);
      });
    }
    const sig = [m.subs, m.videoCount, m.recentAvg, m.avgLength, m.freq, m.revenue, m.delta7, m.subsPct, m.viewsPct].join("|");
    if (host.dataset.sig === sig && host.shadowRoot.querySelector(".card")) return;
    host.dataset.sig = sig;
    host.shadowRoot.innerHTML =
      "<style>" + BANNER_CSS + "</style><div class='card" + (bannerCollapsed ? " collapsed" : "") + "'>" + bannerHTML(m) + "</div>";
    const card = host.shadowRoot.querySelector(".card");
    const hdr = host.shadowRoot.querySelector(".hdr");
    if (hdr) hdr.addEventListener("click", () => {
      bannerCollapsed = !bannerCollapsed;
      card.classList.toggle("collapsed", bannerCollapsed);
      try { chrome.storage.local.set({ tiq_banner_collapsed: bannerCollapsed }); } catch (e) {}
    });
  }

  /* ---- channel: "Export for AI" pill beside Monetized (Claude-orange) ---- */
  function setChannelExport(handlers) {
    const sub = document.querySelector(
      "yt-subscribe-button-view-model, ytd-subscribe-button-renderer, #subscribe-button button, #subscribe-button"
    );
    if (!sub) return;
    const anchor =
      document.getElementById("tiq-mon-pill") || sub.closest(".ytFlexibleActionsViewModelAction") || sub;
    let pill = document.getElementById("tiq-export-pill");
    if (!pill) {
      pill = document.createElement("button");
      pill.id = "tiq-export-pill";
      pill.type = "button";
      pill.textContent = "⤓ Export for AI";
      pill.addEventListener("click", () => {
        const orig = "⤓ Export for AI";
        pill.textContent = "Exporting…";
        handlers && handlers.onExport && handlers.onExport({ includeTranscripts: true }, (msg) => {
          pill.textContent = msg || orig;
          if (msg && /saved|Failed|✓/i.test(msg)) setTimeout(() => (pill.textContent = orig), 4000);
        });
      });
    }
    if (!pill.isConnected || pill.previousElementSibling !== anchor) anchor.insertAdjacentElement("afterend", pill);
    pill.style.cssText =
      "appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;gap:5px;height:36px;margin-left:8px;" +
      "padding:0 16px;box-sizing:border-box;border:0;cursor:pointer;border-radius:18px;font:700 14px Inter,system-ui,sans-serif;" +
      "white-space:nowrap;align-self:center;color:#fff;background:linear-gradient(100deg,#ff7a18,#f5511e);box-shadow:0 2px 8px rgba(245,81,30,.35);";
  }

  function clearWatch() { const r = document.getElementById("tiq-watch-stats"); if (r) r.remove(); }
  function clearChannel() {
    ["tiq-mon-pill", "tiq-export-pill", "tiq-channel-banner"].forEach((id) => { const e = document.getElementById(id); if (e) e.remove(); });
  }
  function clear() { clearWatch(); clearChannel(); }

  root.TIQInline = { setChannelMonetization, setChannelBanner, setChannelExport, setWatchStats, clearWatch, clearChannel, clear };
})(typeof globalThis !== "undefined" ? globalThis : window);
