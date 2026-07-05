/* TubeIQ — options page logic. */
(function () {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const DEFAULTS = {
    enabled: true, showWatch: true, showChannel: true, showSearch: true, collapsed: false, apiKey: "",
    badges: true, subBadges: true, masthead: false, myChannel: "", niche: "", audienceGeo: "us", vphBackend: "",
  };

  function bg(msg) {
    return new Promise((res) => chrome.runtime.sendMessage(msg, (r) => { void chrome.runtime.lastError; res(r); }));
  }
  function setStatus(text, kind) {
    const el = $("#status");
    el.textContent = text;
    el.className = "status" + (kind ? " " + kind : "");
  }

  function load() {
    chrome.storage.sync.get(DEFAULTS, (s) => {
      document.querySelectorAll(".tog input[data-key]").forEach((b) => {
        b.checked = !!s[b.dataset.key];
      });
      $("#apiKey").value = s.apiKey || "";
      $("#myChannel").value = s.myChannel || "";
      $("#niche").value = s.niche || "";
      $("#audienceGeo").value = s.audienceGeo || "us";
      $("#vphBackend").value = s.vphBackend || "";
    });
  }

  function saveChannel() {
    chrome.storage.sync.set(
      { myChannel: $("#myChannel").value.trim(), niche: $("#niche").value, audienceGeo: $("#audienceGeo").value },
      () => setStatus("Saved.", "ok")
    );
  }

  // toggles save immediately
  document.querySelectorAll(".tog input[data-key]").forEach((b) =>
    b.addEventListener("change", () => chrome.storage.sync.set({ [b.dataset.key]: b.checked }))
  );

  $("#toggleKey").addEventListener("click", () => {
    const inp = $("#apiKey");
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    $("#toggleKey").textContent = show ? "Hide" : "Show";
  });

  $("#save").addEventListener("click", () => {
    chrome.storage.sync.set({ apiKey: $("#apiKey").value.trim() }, () => setStatus("Saved.", "ok"));
  });

  $("#test").addEventListener("click", async () => {
    const key = $("#apiKey").value.trim();
    if (!key) { setStatus("Enter a key first.", "err"); return; }
    setStatus("Testing…");
    await new Promise((r) => chrome.storage.sync.set({ apiKey: key }, r));
    // "Me at the zoo" — the first YouTube video, always public.
    const res = await bg({ type: "ytVideo", videoId: "jNQXAC9IVRw" });
    if (res && res.ok) {
      const views = res.viewCount == null ? null : res.viewCount.toLocaleString();
      setStatus(views != null ? `Working — sample video has ${views} views.` : "Working — key is valid.", "ok");
    } else setStatus("Failed: " + ((res && res.error) || "unknown error"), "err");
  });

  $("#saveVph").addEventListener("click", () => {
    let url = $("#vphBackend").value.trim().replace(/\/+$/, "");
    if (url && !/^https:\/\//.test(url)) { setStatus("Backend URL must start with https://", "err"); return; }
    chrome.storage.sync.set({ vphBackend: url }, () => setStatus("Saved.", "ok"));
  });

  $("#saveChannel").addEventListener("click", saveChannel);
  $("#niche").addEventListener("change", saveChannel);
  $("#audienceGeo").addEventListener("change", saveChannel);

  load();
})();
