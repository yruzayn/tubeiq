# TubeIQ — Architecture & Design Master Doc

A complete map of how TubeIQ works: every layer, every major feature, the key
methods, and — most importantly — **why each technique was chosen and what
alternative was rejected**. Read top-to-bottom once and you own this codebase.

**What TubeIQ is:** a Manifest V3 Chrome/Edge extension that overlays vidIQ-style
analytics on YouTube (outlier scores, VPH/velocity, revenue estimates,
monetization detection, transcript + AI export), plus an optional self-hosted
**Cloudflare backend** that measures *real* recent view-velocity.

**Positioning that shapes every decision:** free, no-login, private, honest. This
is why so many features have a "works without an API key" fallback, why numbers are
labeled truthfully (`lifetime average` vs `measured`), and why history is built
locally instead of via OAuth.

---

## Table of contents
1. [The big picture — three worlds](#1-the-big-picture--three-worlds)
2. [Layer 1 — MV3 foundation (manifest + MAIN injector)](#2-layer-1--mv3-foundation)
3. [Layer 2 — the orchestrator (content.js)](#3-layer-2--the-orchestrator)
4. [Layer 3 — grid badges + outlier math](#4-layer-3--grid-badges--outlier-math)
5. [Layer 4 — transcripts + AI export](#5-layer-4--transcripts--ai-export)
6. [Layer 5 — the UI tier](#6-layer-5--the-ui-tier)
7. [Layer 6 — service worker + shared libs](#7-layer-6--service-worker--shared-libs)
8. [Layer 7 — the VPH backend (Cloudflare)](#8-layer-7--the-vph-backend)
9. [Cross-cutting principles](#9-cross-cutting-principles)
10. [File reference](#10-file-reference)
11. [YouTube internals glossary](#11-youtube-internals-glossary)

---

## 1. The big picture — three worlds

A Chrome extension runs code in three isolated places. Understanding this split is
understanding TubeIQ:

```
┌──────────────────────────── a YouTube tab ─────────────────────────────┐
│                                                                         │
│  ① MAIN world — src/main/inject_main.js  (runs WITH page's own JS)       │
│     • only place that can read YouTube's in-page globals:               │
│       ytInitialPlayerResponse, movie_player.getPlayerResponse(),        │
│       ytInitialData, ytcfg (InnerTube key/context/visitorData)          │
│     • reads → sanitizes → window.postMessage to ②                       │
│                          │  (trust boundary: MAIN is spoofable)         │
│  ② ISOLATED world — content scripts (extension's private sandbox)        │
│     content.js (brain) · badges.js · transcript.js · export.js ·        │
│     ui.js · inline.js · masthead.js · libs (format/seo/estimate/cards)  │
│     • DOM scraping, all metric computation, all UI (Shadow DOM)         │
│     • treats ① data as UNTRUSTED → escapes before render                │
│                          │  chrome.runtime.sendMessage                  │
└──────────────────────────┼──────────────────────────────────────────────┘
                           ▼
   ③ SERVICE WORKER — src/background/service_worker.js  (background, no page)
      • ALL network calls live here (YouTube Data API, channelStats, vphSync)
      • why: youtube.com's CORS/CSP blocks content-script cross-origin fetches,
        and the API key must never touch a page-reachable world
                           │
                           ▼
   ☁️  VPH backend — backend/ (Cloudflare Worker + D1)
      • measures recent view-velocity from a server-side time-series
```

**One-line mental model:** **MAIN** extracts data → **ISOLATED** computes & renders
→ **SERVICE WORKER** talks to the internet → **backend** measures velocity over time.

The data flow for a watch page:
```
inject_main.js reads getPlayerResponse()
   → postMessage → content.js merges it with DOM scrape + (optional) Data API
   → builds one model → UI.renderWatch() paints the Shadow-DOM panel
   → badges.js paints per-thumbnail pills; service worker fetches subs/VPH
```

---

## 2. Layer 1 — MV3 foundation
`manifest.json`, `src/main/inject_main.js`

**Job:** get YouTube's private in-page data into the extension. YouTube is a SPA
whose useful data (views, publishDate, likes, caption tracks, channelId, the
InnerTube session) lives in page-global JS variables and on the live `movie_player`
element. A normal content script runs in an *isolated world* that shares the DOM
but **not** the page's JS objects, so it cannot see those globals.

**How it works:**
- `manifest.json` declares **two** content-script entries on the same YouTube URLs:
  entry 1 = just `inject_main.js` with `world: "MAIN"` at `run_at: document_start`;
  entry 2 = the 13-file isolated bundle at `document_idle`.
- `inject_main.js` scrapes the globals and `window.postMessage`s a small sanitized
  snapshot (`{source:"tubeiq-main", href, watch, channel, likes, cfg}`) to the
  isolated world.

**Key methods:** `freshPlayerResponse()`, `collectWatch()`, `collectChannel()`,
`collectCfg()`, `deepFindLikes()`, `send()`, `schedule()`.

**Design decisions — why this, not that:**

| Decision | Why | Rejected alternative |
|---|---|---|
| A dedicated **MAIN-world** content script | Only MAIN can read page globals; MV3 lets you request it declaratively | Isolated world *can't* see the globals; the MV2 `createElement('script')` inject trick is racy and CSP-blocked; DOM-text scraping loses publishDate, caption URLs, exact counts |
| **`postMessage`** as the bridge | MAIN & ISOLATED share the DOM/event target but not JS refs → structured-clone messaging is the only channel | `chrome.runtime` is unavailable in MAIN; DOM-attribute stashing is clumsier |
| **`getPlayerResponse()` > `window.ytInitialPlayerResponse`** | The global is set once and **goes stale on SPA nav** (wrong views/date → wrong VPH); the live player element is always current | Trusting the global → wrong analytics after any in-app navigation (kept only as a first-paint fallback) |
| **Staggered send** at 0/400/1200/2500/4500 ms + SPA events | YouTube populates data asynchronously after navigation; one read misses late fields (likes) | A single read races hydration; a MutationObserver/`setInterval` is heavier and never stops |
| **Split timing:** MAIN at `document_start`, isolated at `document_idle` | MAIN must attach listeners before YouTube boots; the heavy UI bundle needs the DOM to exist | Swap either and the extension breaks |
| **Field-picking** collectors + per-collector try/catch | Small payload, decoupled from YouTube's schema, one renamed field can't kill the snapshot | Posting raw `ytInitialData` wholesale: huge clone cost, can throw |

**Gotchas guarded:** the stale-SPA-state bug (the #1 cause of wrong VPH); spoofable
MAIN messages (tagged + origin-scoped, receiver validates); schema drift (per-collector
try/catch + depth-capped recursion); `adsSeen` is only a *weak* monetization hint.

---

## 3. Layer 2 — the orchestrator
`src/content/content.js` (765 lines — the brain)

**Job:** own the whole panel lifecycle. Detect the page type, survive SPA nav, merge
MAIN-world data with DOM scraping into one model, compute every metric, produce the
monetization verdict, snapshot history locally, and delegate rendering. It is the
only file wiring chrome glue + settings + all sibling modules — and it **never holds
the API key** (only a `hasApiKey` boolean).

**Key features & methods:**
- **Routing:** `getRoute()` (watch/shorts/search/channel), `videoIdFromUrl()`.
- **Render loop:** `scheduleRender()` fires `renderRoute()` at 60ms then 300/900/1800/3500ms.
- **Merge:** `renderWatch()`/`renderChannel()` trust MAIN data **only if its
  videoId/pathname matches the live page**, then layer DOM scrape, then optional API.
- **Memoization:** `unchanged(container, sig)` skips a repaint if a signature string
  of the load-bearing fields is identical (the loop fires 5×/nav).
- **VPH:** `vph = viewCount / hoursSince(publish)`, null-guarded.
- **Monetization pipeline:** strict visible+text `hasJoin` shortcut → else
  `checkMonetizationByAds()` (cache → sub-gate → fetch `/videos` for clean IDs →
  sample 5 → `yt_ad` early-exit).
- **Local history:** `trackVideo()`/`trackChannel()`/`getDeltas()`.

**Design decisions — why this, not that:**

| Decision | Why | Rejected alternative |
|---|---|---|
| **Staggered re-render** (not single) | YouTube hydrates over hundreds of ms; passes upgrade the panel as data lands; the memo makes extra passes free | `MutationObserver` on body fires constantly; a single render shows blanks |
| **Signature-string memo** | The loop fires 5×; naive re-render flickers & wipes typed input | A vdom diff is overkill; deep-compare is slower |
| **Trust-gate MAIN by videoId/path** | `postMessage` can lag/spoof; prevents cross-video data bleed after nav | Blindly trusting → wrong video's data paints |
| **Fetch clean IDs from `/videos`** for monetization | The loaded grid has Shorts/featured/wrong videos → false "not monetized" | Grid-only = wrong; Data API needs a key/quota |
| **`yt_ad` sample (1st/25/50/75/last) + early-exit** | Watch HTML has `"yt_ad","value":"1"` only when ads serve — the best free signal; spread catches partial monetizers | Newest-only misses partial; all-videos = too many fetches; Join-only misses ad-monetized |
| **`MON_ALGO`-versioned, definitive-only cache** | Bump the constant → instantly invalidate stale verdicts after a fix; never cache "unknown" so transient failures re-check | Plain TTL freezes a buggy verdict for a week |
| **Local history snapshots** | YouTube exposes only running *totals*, never a series; this is the only way to show 7-day gains | Scraping a series is impossible; Analytics API needs OAuth (breaks no-login) |
| **Store only `hasApiKey`** | Content script is page-reachable; the real key stays in the SW | Loading the key here exposes it to page scripts |

**Gotchas guarded (14 of them):** cross-video bleed (re-checks `videoIdFromUrl()`
after every await); flicker/lost-input (sig memo); the **empty hidden
`#sponsor-button`** that false-positived "Monetized" (now requires visible + "join"
text); `yt_ad` over-reporting sub-1000 channels (sub-gate); maxres thumbnail
placeholder (<1500-byte reject); owner-detection scoped to the header (else it
matches the global Studio link); context-invalidation swallowing; cache wipe on key
change; null-guarded math.

---

## 4. Layer 3 — grid badges + outlier math
`src/content/badges.js`, `src/lib/outlier.js`

**Job:** the pills *under each thumbnail* across feeds — a VPH velocity pill, an
outlier-multiplier pill (colored by tier), and an optional subscriber pill. All from
on-page data; the only network is crowdsource VPH + channel-stats (via the SW).

**How it works:**
- A debounced `MutationObserver` → `scanSoon()` (200ms) → `scan()` discovers cards.
  A cheap `quickId()` + `data-tiqVid` gate skips already-painted cards before the
  heavier `Cards.parse()`.
- **Record-before-paint:** every card's views go into the baseline before any paints,
  so the median is as complete as possible at first paint.
- **Baseline:** `channelViews` Map keyed by `channelKey|format` (`|s` Shorts / `|l`
  long); `baselineFor()` = **median of the *other* same-format videos** (needs ≥5).
- **Outlier:** `Outlier.multiplier()` = views/median; `bracket()` → tiers: `<2` grey,
  `2–5` blue, `5–10` purple, `10–20` red, `20+` magenta.
- **VPH pill:** measured backend velocity if available (`vphMem`), else lifetime avg
  — with **honest tooltips**.
- **Crowdsource:** `queueVph()`/`syncVph()` batch view snapshots + request measured
  VPH for ≤80 on-page videos through the SW, then repaint only newly-measured ones.

**Design decisions — why this, not that:**

| Decision | Why | Rejected alternative |
|---|---|---|
| **Median, not mean** baseline | View counts are right-skewed; one viral video drags a mean up and hides every real outlier (the median is robust — that's the point) | Mean is contaminated by the very signal you're measuring |
| **Exclude the scored video** from its own baseline | Otherwise it biases its own multiplier toward 1× | Including all is simpler but self-contaminating |
| **Per-channel AND per-format keying** | Shorts vs long-form have wildly different view scales; mixing makes every Short look like an outlier | A single per-channel baseline conflates two distributions |
| **Debounce + quickId gate + `requestIdleCallback`** | YouTube fires a torrent of mutations while scrolling; coalesce + defer so badges never jank scroll | Reacting per-mutation thrashes layout; polling wastes/lags |
| **Pending-outlier queue** | With <5 samples no honest outlier exists; park the card and repaint when the baseline matures (≥6) | Showing an outlier with <5 samples is meaningless |
| **Measured VPH > lifetime, honest tooltips** | Lifetime avg badly mis-states fresh/old videos; degrade gracefully and *tell the truth* about which basis is shown | Always-lifetime is less useful; always-measured leaves most pills blank |
| **8-worker channel-stats pool** | Steady throughput; repaint each channel the instant *its* fetch lands | `Promise.all` (unbounded) rate-limits; serial is slow |

**Gotchas guarded:** nested-lockup double-count (skip `yt-lockup-view-model` inside
`ytd-rich-item-renderer`); recycled DOM (dedupe by videoId); detached-node cleanup;
`CSS.escape` on the id selector; `resetTransient()` on nav to bound Map growth;
empty-row cleanup; wrong-channel sub-pill prevented by exact-href match.

---

## 5. Layer 4 — transcripts + AI export
`src/content/transcript.js`, `src/content/export.js`

**Job:** (1) reliably extract a video's transcript despite YouTube's **PO-token**
(proof-of-origin) wall, and (2) bundle a whole channel into an AI-ready dossier.

**The central insight:** both files run **inside the content script** so every fetch
is same-origin on youtube.com and inherits the user's cookies, `visitorData`, and the
page-minted PO token — the one thing a cold service-worker fetch cannot do.

**Layered transcript strategy** (`get()` tries in order, first success wins):
1. **DOM-scrape** YouTube's own rendered "Show transcript" panel — *most reliable*,
   because YouTube already solved auth/PO-token; we just read `ytd-transcript-segment-renderer`.
2. In-page `captionTracks` → timedtext `&fmt=json3`.
3. Fresh `youtubei/v1/player` tracks (for arbitrary videos in bulk export).
4. `youtubei/v1/get_transcript` panel API (sidesteps timedtext entirely).

**Design decisions — why this, not that:**

| Decision | Why | Rejected alternative |
|---|---|---|
| **Fetch in the content script** (same-origin, credentialed) | Inherits cookies + PO token → PO-gated captions return real data | The **old** SW fetch was a cold request → empty-200 on exactly the videos users want |
| **DOM-scrape FIRST** | YouTube solved auth when it rendered the panel; reading the DOM is bulletproof for the on-screen video | timedtext/youtubei APIs are PO-walled (empty-200) — kept only as backup/bulk |
| **Empty-200 → `restricted`** | YouTube returns 200 + zero-length body on a PO-gated track; status alone lies | Treating 200 as success throws on `JSON.parse('')` |
| **429 → `rate` sentinel + pool abort after 6** | Back off instead of hammering an already-throttled session into a ban | Throwing conflates errors; null keeps hammering |
| **5-worker pool, shared cursor** | Balances throughput vs YouTube's tolerance for the shared PO token | `Promise.all` mass-429s; serial is too slow |
| **Data API + `scrapeGrid()` fallback** | Full catalog with a key; a clearly-labeled "limited" export without one | Requiring a key blocks no-login users |
| **\`\`\` → ''' fence guard** | User text with triple-backticks can't break out and corrupt the Markdown | — |

**Gotchas guarded:** empty-200 wall; cold-fetch failure (the whole reason this lives
in the content script); throttle amplification; Markdown injection; `lastFail` keeps
the *first, most-informative* failure; transcripts deliberately **not** gated behind
`channel.limited` (the in-session fetcher needs no key).

---

## 6. Layer 5 — the UI tier
`src/content/ui.js`, `inline.js`, `masthead.js`, `askai.js`

**Job:** all presentation. `TIQUI` = the Shadow-DOM panels; `TIQInline` = native pills
(monetization, Export-for-AI) beside Subscribe + the full-width channel banner above
the tabs + the under-title watch chips; `TIQMasthead` = the top-bar stat strip;
`TIQAskAI` = a parked "Ask AI" driver (flag-off). View/wiring only — math is in
`TIQEstimate`, formatting in `TIQFormat`.

**Notable features:** Shadow-DOM host with `all: initial` (two-way CSS isolation);
revenue dropdowns (niche transient, geo persists); the hoverable daily-progress SVG
chart (`progChart` pre-bakes point geometry, `wireProgress` does nearest-x hover);
the bundled Inter font injected **once** at document level (visible inside shadow
trees).

**Design decisions — why this, not that:**

| Decision | Why | Rejected alternative |
|---|---|---|
| **Shadow DOM `all:initial`** | Two-way CSS isolation — YouTube can't style us, we can't leak into YouTube | Prefixed classes still leak; an iframe breaks layout flow & fonts |
| **Doc-level `@font-face` once** | One injection serves every shadow tree | Per-shadow duplicates; default Roboto loses brand |
| **Pre-baked chart points** | Compute geometry at render, tiny hover lookup | Recomputing on hover is fragile; per-point DOM nodes are heavier |
| **Native setter + Enter** (Ask-AI) | YouTube's framework ignores plain `.value =`; Enter posts even when Send is disabled | An automation lib is overkill |
| **Local sub tracking** (masthead) | Honest deltas without OAuth | Analytics API is out of scope; fabricating is dishonest |

**Gotchas guarded:** pill inserts *after* the flexible-action slot (else it lands
inside Subscribe); banner sig hash avoids flicker; keyword input stops key events from
reaching YouTube; `estimateCurve` returns null under 2 days of data; masthead polls
500ms + `yt-navigate-finish`.

---

## 7. Layer 6 — service worker + shared libs
`src/background/service_worker.js`, `src/lib/{format,seo,estimate,cards}.js`, options/popup

**Job:** the SW owns **all** network; the libs are pure (no DOM/IO), loaded as IIFEs
that attach to `globalThis` (no bundler).

**Features:** a message-router (`onMessage` switch, `run` helper returns `true` to keep
the MV3 port open for async replies); `channelStats` (Data API if keyed, else fetch the
public `/videos` page and regex the sub count — cached 7 days); keyword `suggest` via
the keyless `client=firefox&ds=yt` autocomplete; the Data API v3 wrappers (`ytVideo`,
`ytChannel`, `ytSubs` 50/batch, `ytChannelFull`); `vphSync` (POST `/snapshot` + `/vph`).
Libs: `TIQFormat` (parseHuman/abbrev/timeAgo, `hoursSince` clamped at 1), `TIQSeo`
(9 weighted checks → A–E grade), `TIQEstimate` (`views/1000 × RPM × geo × length ×
season` → lo/mid/hi), `TIQCards` (parses id/views/age across legacy + 2025 lockup
layouts).

**Design decisions — why this, not that:**

| Decision | Why | Rejected alternative |
|---|---|---|
| **SW is the sole network origin** | youtube.com CSP/CORS blocks content-script fetches; the SW (extension origin) proxies and hides the key | Content-script fetch leaks the key + is blocked |
| **Keyless `/videos` scrape for subs** | Sub counts without forcing an API key (no-login) | Requiring the Data API forces a key on everyone |
| **`videos.list` 50-id batching, never `search.list`** | 1 quota unit per 50 videos; `search.list` is 100 units | search.list burns the whole daily quota in 100 calls |
| **`nokey` sentinel + partial-on-error + 7-day cache** | Uniform graceful degradation; the UI never goes blank | Throwing/aborting; no cache; `storage.sync` for big data |
| **Pure IIFE libs** | Load everywhere with no build step | A bundler/modules add tooling for a small extension |
| **Revenue as lo/mid/hi range** | Estimates are inherently fuzzy; a range is honest (geo dominates) | A single fake-precise number; there is no public RPM API |

**Gotchas guarded:** `run` returns `true` to hold the MV3 port; scrape `videoCount`
is null (first "N videos" is an i18n plural); `hl=en&gl=US` forced; `credentials:omit`
(cookie-free); the **transcript route was removed from the SW** (cold fetches got
empty-200s — now in-session); `hoursSince` clamps at 1 to avoid divide-by-zero VPH.

---

## 8. Layer 7 — the VPH backend
`backend/src/index.js`, `schema.sql`, `seed/load-seeds.mjs` (Cloudflare Worker + D1)

**The premise:** VPH is a *rate* (dx/dt). A single page load gives one `(views, t)`
point — you physically cannot compute a derivative from one sample. So velocity is
measured **server-side** by storing a time-series of public view counts and
subtracting two points. (This is exactly how vidIQ does it.)

**Three jobs:**
1. **Crowdsource** — `POST /snapshot` stores view counts the overlay sees (free, instant, for the videos people actually look at).
2. **Discover** — the `*/3` cron `discoverRss()` pulls each seed channel's free RSS feed (`youtube.com/feeds/videos.xml?channel_id=…`) for its newest uploads — **zero API quota** — pre-warming channels before anyone visits.
3. **Snapshot** — the `*/2` cron `snapshotTracked()` re-fetches stats via `videos.list` (50 IDs = 1 quota unit), producing the second point that turns `building` into `measured`.

`POST /vph` computes the two-point delta: newest snapshot minus the first one ≥
`MIN_GAP` (12h) older, `/ hours`. Tables: `snap` (the series), `video`, `channel`.

**Design decisions — why this, not that:**

| Decision | Why | Rejected alternative |
|---|---|---|
| **Server-side time-series, diffed into a rate** | The only correct way to get *current* velocity | Client-side `totalViews/age` = lifetime avg → fresh spikes invisible, old virals look slow |
| **`MIN_GAP` = 12h** when picking the prev point | Two close points → tiny noisy dt → wild VPH; 12h floor gives a stable rate | Immediate-prev = garbage dt; oldest-always drifts to lifetime avg |
| **`measured` vs `building` basis** | With <2 points there's literally no rate — say so, don't fabricate | `0` reads as "dead"; `null` gives the UI nothing |
| **RSS for discovery, not the API** | Zero quota; saves the 10k units/day for the snapshots that actually build the series; pre-warms channels | `search.list` = 100 units/call; even `playlistItems` wastes quota |
| **`videos.list` 50 IDs/call** | 50 view counts per quota unit → 500k stats/day on free | One-per-call = 50× the quota |
| **Cloudflare Workers + D1** | Free tier covers it (100k req/day, 5GB, built-in cron, edge, zero-ops) | A VPS+Postgres needs patching/scaling/cron daemon for no benefit at this scale |
| **Seed channel-IDs via Wikidata P2397 + RSS** | ~148k notable channels from one free SPARQL scan; storing *channel* IDs makes RSS self-renewing | Scraping YouTube (fragile/ToS); seeding *video* IDs (no auto-refresh) |
| **One API key, never shard** | Multiple keys/projects for one use case is a ToS violation that bans the account | Key rotation = ban risk |
| **Tunable constants** (`RSS_PER_TICK`, `SNAP_CALLS_PER_TICK`, `SNAP_REFRESH_H`…) | Sized to the free ceilings (50 subrequests/invocation, 100k D1 writes/day, 10k API units/day) → ~35–40k videos tracked; bump on the $5/mo plan for 250k+ | Hardcoding throws/throttles on free |

**Gotchas guarded:** hourly snapshot dedup (`INSERT … WHERE NOT EXISTS`); the
`MIN_GAP` noisy-rate guard; `Math.max(0, …)` so a view-count correction can't make VPH
negative; `dt<=0 → building`; strict `VID`/`UC` regex validation; batch chunking
against platform caps; `discoverRss` always stamps `last_rss` even on failure so a
dead channel can't starve the queue; snapshot prioritizes freshest uploads; RSS parsed
by regex/split (Workers have no DOMParser).

> **Live status:** deployed on Cloudflare Workers (free tier), seeded with 2,000
> channels, both crons running. Measured VPH builds ~20h after first snapshot
> (each video needs its 2nd point). Deploy your own with `wrangler deploy` — see
> `backend/README.md`.

---

## 9. Cross-cutting principles

These show up in every layer and define TubeIQ's character:

- **Honest positioning.** Numbers are labeled by basis (`lifetime average` vs
  `measured`), revenue is a range, monetization says `building`/`Can't check` rather
  than guessing. No fabricated precision.
- **Works without an API key.** Every keyed path has a keyless fallback (sub scrape,
  grid export, in-session transcripts). The key is *optional enrichment*.
- **Trust boundary.** MAIN-world data is untrusted (spoofable, can lag) → validated by
  id/path and HTML-escaped before render. The key never leaves the SW.
- **Defensive chrome glue.** Every `chrome.*` call is wrapped (`safe`, `bg`,
  `void lastError`) so an extension reload mid-session degrades gracefully instead of
  throwing into the page.
- **Free-tier discipline.** Caching (7-day subs/monetization, local history),
  batching, debouncing, and the backend's tuned constants all keep cost at zero.
- **Graceful, progressive UI.** The staggered render loop + memo + pending-outlier
  queue mean the overlay *fills in* correctly as YouTube hydrates, never flickering.

---

## 10. File reference

| File | Lines | Role |
|---|---|---|
| `manifest.json` | 67 | MV3 config: 2 content-script worlds, permissions, SW, fonts |
| `src/main/inject_main.js` | 176 | MAIN-world data extractor → postMessage |
| `src/content/content.js` | 765 | Orchestrator: routing, model, monetization, VPH, history |
| `src/content/badges.js` | 327 | Grid pills: VPH + outlier + subs, crowdsource sync |
| `src/lib/outlier.js` | 48 | Pure math: median baseline, multiplier, tier brackets |
| `src/content/transcript.js` | 192 | Layered PO-token-aware transcript fetcher |
| `src/content/export.js` | 174 | Channel → AI dossier (md/json), bulk transcript pool |
| `src/content/ui.js` | 649 | Shadow-DOM panels, revenue UI, progress chart |
| `src/content/inline.js` | 235 | Native pills (monetization/export), channel banner, watch chips |
| `src/content/masthead.js` | 109 | Top-bar stat strip + local sub tracking |
| `src/content/askai.js` | 115 | Parked "Ask AI" driver (flag-off) |
| `src/background/service_worker.js` | 294 | All network: Data API, channelStats, suggest, vphSync |
| `src/lib/format.js` | 92 | parseHuman / abbrev / timeAgo / hoursSince |
| `src/lib/seo.js` | 140 | Title/desc/tag SEO scoring (A–E) |
| `src/lib/estimate.js` | 142 | Revenue range (RPM × geo × length × season) |
| `src/lib/cards.js` | 138 | Robust card parsing across YouTube layouts |
| `src/options/*`, `src/popup/*` | — | Settings (incl. `vphBackend`) + per-route popup |
| `backend/src/index.js` | 193 | Cloudflare Worker: /snapshot /vph /seed-channels + crons |
| `backend/schema.sql` | 28 | D1 schema: snap / video / channel |
| `backend/seed/load-seeds.mjs` | 78 | Wikidata + file → /seed-channels loader |

---

## 11. YouTube internals glossary

- **`ytInitialPlayerResponse`** — page-global with the current video's details; **goes
  stale after SPA navigation** (the bug `getPlayerResponse()` fixes).
- **`movie_player.getPlayerResponse()`** — live player method; always the current video.
- **`ytInitialData`** — page-global with rendered page data (likes live here, deep).
- **`ytcfg`** — holds `INNERTUBE_API_KEY`, `INNERTUBE_CONTEXT`, `VISITOR_DATA` — the
  session needed to call `youtubei/v1/*` same-origin.
- **InnerTube (`youtubei/v1/*`)** — YouTube's internal API (player, next, get_transcript).
- **PO token** (proof-of-origin) — gates `timedtext` captions; a cold fetch gets an
  empty-200, an in-session content-script fetch succeeds.
- **`yt_ad`** — `"key":"yt_ad","value":"1"` in watch HTML = ads serve on this video
  (the monetization signal; sub-gated because YouTube serves ads on non-YPP channels too).
- **`yt-navigate-finish` / `yt-page-data-updated`** — events YouTube fires on SPA nav.
