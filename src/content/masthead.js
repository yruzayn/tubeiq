/* TubeIQ — masthead "my channel" stat strip (globalThis.TIQMasthead).
   Injects subs / total views / latest-video views-per-hour into YouTube's top bar.
   Uses PUBLIC data via the Data API (needs key + a channel set in options).
   Private "today's views/revenue" would need OAuth — intentionally out of scope. */
(function (root) {
  "use strict";
  const F = root.TIQFormat;
  let settings = { masthead: false, myChannel: "", hasApiKey: false };
  let cache = null, cacheAt = 0, fetching = false, waitTimer = null;

  function bg(msg) {
    return new Promise((res) => { try { chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r); }); } catch (e) { res(null); } });
  }
  function active() { return settings.masthead && settings.myChannel; } // works without an API key now

  // Record subscriber count over time (local) and return the ~7-day gain.
  function trackSubs(handle, subs) {
    return new Promise((res) => {
      try {
        chrome.storage.local.get({ tiq_subhist: {} }, (s) => {
          const hist = (s && s.tiq_subhist) || {};
          const arr = hist[handle] || [];
          const last = arr[arr.length - 1];
          if (subs != null && (!last || Date.now() - last.t > 12 * 36e5)) {
            arr.push({ t: Date.now(), v: subs });
            while (arr.length > 40) arr.shift();
            hist[handle] = arr;
            chrome.storage.local.set({ tiq_subhist: hist });
          }
          const cutoff = Date.now() - 7 * 864e5;
          let ref = null;
          for (const e of arr) if (e.t <= cutoff) ref = e;
          res(ref && subs != null ? subs - ref.v : null);
        });
      } catch (e) { res(null); }
    });
  }

  async function getData() {
    if (cache && Date.now() - cacheAt < 5 * 60 * 1000) return cache;
    if (fetching) return cache;
    fetching = true;
    const r = await bg({ type: "channelStats", target: settings.myChannel, fresh: true });
    fetching = false;
    if (r && r.ok) {
      const latest = r.latest || null;
      let vph = null;
      if (latest && latest.views != null && latest.publishedAt) {
        const h = F.hoursSince(latest.publishedAt);
        if (h) vph = latest.views / h;
      }
      const delta7 = await trackSubs(settings.myChannel, r.subs);
      cache = { subs: r.subs, totalViews: r.totalViews, videoCount: r.videoCount, title: r.title, vph, delta7 };
      cacheAt = Date.now();
    }
    return cache;
  }

  function pill(icon, value, title) {
    return `<span title="${title}" style="display:inline-flex;align-items:center;gap:3px;padding:0 6px;color:#f1f1f1;font-size:12px;font-weight:600;">${icon}<b style="font-weight:700">${value}</b></span>`;
  }

  function render(d) {
    const buttons = document.querySelector("ytd-masthead #buttons") || document.querySelector("ytd-masthead #end");
    if (!buttons) return false;
    let el = document.getElementById("tiq-masthead");
    if (!el) {
      el = document.createElement("div");
      el.id = "tiq-masthead";
      el.title = "TubeIQ — your channel (public stats)";
      el.style.cssText =
        "display:flex;align-items:center;height:36px;margin-right:8px;padding:0 6px;border-radius:18px;" +
        "background:linear-gradient(100deg,rgba(255,31,82,.18),rgba(178,27,208,.18));border:1px solid rgba(255,255,255,.12);cursor:default;";
      buttons.prepend(el);
    }
    if (!d) { el.innerHTML = `<span style="color:#aaa;font-size:12px;padding:0 6px">TubeIQ</span>`; return true; }
    let html = pill("👤", F.abbrev(d.subs), "your subscribers");
    if (d.delta7 != null) html += pill("📈", "+" + F.abbrev(d.delta7), "subs/views gained — last 7 days (tracked locally)");
    if (d.totalViews != null) html += pill("👁", F.abbrev(d.totalViews), "total channel views");
    if (d.vph != null) html += pill("⚡", F.abbrev(d.vph) + "/h", "latest video views/hour");
    el.innerHTML = html;
    return true;
  }

  function remove() { const el = document.getElementById("tiq-masthead"); if (el) el.remove(); }

  function tick() {
    if (!active()) { remove(); return; }
    // masthead may not exist yet — poll briefly
    if (!render(cache)) {
      clearTimeout(waitTimer);
      waitTimer = setTimeout(tick, 500);
      return;
    }
    getData().then((d) => { if (active() && d) render(d); });
  }

  function init(s) { Object.assign(settings, s || {}); tick(); }
  function update(s) {
    Object.assign(settings, s || {});
    cache = null; cacheAt = 0;
    tick();
  }

  // keep the pill alive across SPA navigation
  document.addEventListener("yt-navigate-finish", () => { if (active()) tick(); }, true);

  root.TIQMasthead = { init, update };
})(typeof globalThis !== "undefined" ? globalThis : window);
