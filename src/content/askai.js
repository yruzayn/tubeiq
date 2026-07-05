/* TubeIQ — "Check with AI": drives YouTube's built-in "Ask" (youchat / Gemini)
   to answer a question about the current video, then reads the answer back out.

   Verified live on the watch page: setting the chat <textarea>'s value via the
   native setter + dispatching a synthetic Enter DOES submit youchat (the visible
   "Send" button stays disabled for synthetic input, but Enter still posts), and
   the reply renders into <you-chat-item-view-model> where we can read innerText.

   Best-effort by nature: the Ask feature is gated (sign-in / region / eligibility)
   and YouTube's markup can change, so run() reports a reason when it can't proceed
   and callers fall back to the copy-prompt handoff. Exposes globalThis.TIQAskAI. */
(function (root) {
  "use strict";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!(el && el.offsetParent !== null);
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim();

  function askButton() {
    return [...document.querySelectorAll("button,[role=button]")].find((e) => {
      const a = (e.getAttribute && e.getAttribute("aria-label")) || "";
      return /^\s*ask questions\s*$/i.test(a) || /^\s*ask questions\s*$/i.test(e.textContent || "");
    });
  }
  function chatInput() {
    return (
      [...document.querySelectorAll("textarea")].find((e) => visible(e) && /ask a question/i.test(e.getAttribute("placeholder") || "")) ||
      [...document.querySelectorAll('yt-chat-input-view-model textarea, [target-id="PAyouchat"] textarea')].find(visible) ||
      null
    );
  }
  function expandDescription() {
    const trig = document.querySelector(
      "#description #expand, ytd-text-inline-expander #expand, #description-inline-expander #expand, tp-yt-paper-button#expand"
    );
    if (trig) { trig.click(); return true; }
    const d = document.querySelector("#description");
    if (d) { (d.querySelector("#snippet") || d).click(); return true; }
    return false;
  }
  async function waitFor(fn, ms) {
    const start = Date.now();
    while (Date.now() - start < ms) { const v = fn(); if (v) return v; await sleep(200); }
    return null;
  }
  function setValue(ta, text) {
    ta.focus();
    const desc = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
    if (desc && desc.set) desc.set.call(ta, text); else ta.value = text;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function pressEnter(ta) {
    ["keydown", "keypress", "keyup"].forEach((type) =>
      ta.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true })));
  }
  const items = () => [...document.querySelectorAll("you-chat-item-view-model")];
  // Greeting / "choose something" / a cluster of suggested follow-up questions —
  // these render as chat items too, so filter them out of answer detection.
  function looksLikeChips(t) {
    if (/not sure what to ask|curious about what you|i'?m here to help|choose something/i.test(t)) return true;
    return (t.match(/\?/g) || []).length >= 3 && t.length < 160;
  }
  // Wait for a NEW chat item (not the echoed prompt, not a chip block) to appear
  // and stop streaming. Tolerant of short answers (e.g. a one-line classification).
  async function waitForAnswer(beforeSet, promptText, timeoutMs) {
    const start = Date.now();
    const pkey = norm(promptText).toLowerCase().slice(0, 30);
    let lastText = "", stableAt = 0;
    while (Date.now() - start < timeoutMs) {
      await sleep(400);
      const cands = items()
        .filter((e) => !beforeSet.has(e))
        .map((e) => norm(e.innerText))
        .filter((t) => t.length >= 2 && !looksLikeChips(t) && (!pkey || t.toLowerCase().indexOf(pkey) === -1));
      // The answer streams in first; sources/follow-ups come after. Prefer a
      // money-bearing line if present, else the first non-chip item.
      const cand = cands.find((t) => /\$|\bRPM\b|\bCPM\b|revenue|earnings/i.test(t)) || cands[0];
      if (cand) {
        if (cand !== lastText) { lastText = cand; stableAt = Date.now(); }
        else if (Date.now() - stableAt > 1500) return cand; // text settled → streaming done
      }
    }
    return lastText || null;
  }

  /* Ask youchat `promptText` about the current video. Resolves
     {ok:true, answer} or {ok:false, reason:'no-ask'|'no-input'|'no-answer'|'error'}. */
  async function run(promptText, opts) {
    opts = opts || {};
    const timeoutMs = opts.timeoutMs || 60000; // YouTube's AI can be slow to stream
    try {
      let ta = chatInput();
      if (!ta) {
        let btn = askButton();
        if (!btn) { expandDescription(); await sleep(700); btn = askButton(); }
        if (!btn) return { ok: false, reason: "no-ask" };
        btn.click();
        ta = await waitFor(chatInput, 6000);
      }
      if (!ta) return { ok: false, reason: "no-input" };
      const before = new Set(items());
      setValue(ta, promptText);
      await sleep(150);
      pressEnter(ta);
      const answer = await waitForAnswer(before, promptText, timeoutMs);
      return answer ? { ok: true, answer } : { ok: false, reason: "no-answer" };
    } catch (e) {
      return { ok: false, reason: "error" };
    }
  }
  // Cheap presence check (only meaningful once the description is expanded).
  const available = () => !!(askButton() || chatInput());

  root.TIQAskAI = { run, available };
})(typeof globalThis !== "undefined" ? globalThis : window);
