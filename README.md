# TubeIQ — YouTube Analytics & SEO (Chrome extension)

A vidIQ-style overlay for YouTube. It injects a stats/SEO panel into watch,
channel, and search pages, and gives you keyword research from the toolbar
popup. **Works with zero setup** by reading the page; an optional YouTube Data
API key unlocks exact numbers.

![icon](icons/icon128.png)

## Features

**Watch / Shorts page panel**
- Views, likes, comments, length, publish age
- **Views per hour** and **views per day** (velocity)
- **Engagement rate** `(likes + comments) / views` and **like rate**
- **Outlier score** vs the channel's own baseline (needs API key)
- **Estimated revenue** range (honest, ad-revenue only)
- **Metadata-hygiene score (0–100, A–E)** — a completeness checklist (title,
  description, tags, hashtags, links, chapters…). Framed as *hygiene, not a
  ranking predictor* — because "SEO scores" are vendor inventions, not signals
  YouTube actually uses.
- **Tags** as chips with one-click **Copy tags**; extracted **top keywords**
- **⤓ Thumbnail** download and **Copy transcript** buttons

**Channel page panel**
- Subscribers, videos, total views, avg views/video
- **Average video length** and **upload frequency** (per week)
- **Monetization** (inferred from public signals — labeled "likely / possibly /
  unknown", never claimed as certain)
- **Estimated monthly revenue** range
- **View-growth tracking** (+views over 7d / 30d) — built locally by snapshotting
  total views on each visit, since YouTube doesn't expose deltas
- **⤓ Export channel → AI** — see below

**Thumbnail badges (Home / Search / channel grids)**
- Colour-coded **outlier multipliers** painted on thumbnails (e.g. `6.9×`),
  computed from the channel's median views, per format (long-form vs Shorts)
- Optional **subscriber-count** badges (needs API key)
- Built with a debounced MutationObserver + IntersectionObserver + idle-time
  writes, so it **doesn't slow YouTube** (the #1 complaint about vidIQ/TubeBuddy)

**Top-bar strip** (optional, needs API key + your channel set)
- Your channel's subs / total views / latest-video views-per-hour, in the masthead

**Channel Export → AI dossier** 🚩
- One click turns a whole channel into a structured **Markdown + JSON** file:
  channel metadata + every video's title, description, tags, stats, thumbnail URL,
  and (optionally) **transcripts** — so you can drop one file into Claude instead
  of screenshotting a channel video by video. With an API key it pulls the full
  catalog; without one it exports the loaded grid.

**Search page + popup**
- **Keyword research** — live YouTube autocomplete suggestions, each with copy
  and "open on YouTube". No fake "search volume" numbers (YouTube doesn't publish
  them); suggestions are the honest demand signal.

**Popup (toolbar)**
- At-a-glance score and stats for the current page
- Keyword research box (works on any tab)
- Quick toggles for panels and badges

## Install (load unpacked)

1. Open `chrome://extensions` in Chrome (or any Chromium browser — Edge, Brave, Arc).
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select this `tubeiq/` folder.
4. Open any YouTube video — the TubeIQ panel appears in the right column.

> Requires Chrome 111+ (uses Manifest V3 `world: "MAIN"` content scripts).

## Optional: YouTube Data API key (exact numbers)

Without a key, TubeIQ reads what the page shows (likes/comments can be
abbreviated, e.g. "1.2K"). For exact counts and full channel totals:

1. Create a key for **YouTube Data API v3** in the
   [Google Cloud Console](https://console.cloud.google.com/apis/library/youtube.googleapis.com).
2. Open the extension's **Settings** (popup → ⚙) and paste the key, then **Test key**.

The key is stored only in your browser (`chrome.storage.sync`) and is sent only
to `googleapis.com`.

## How it works

| Piece | Role |
|-------|------|
| `src/main/inject_main.js` | Runs in the page's JS world; reads YouTube's internal `ytInitialPlayerResponse` / `ytInitialData` and `postMessage`s a sanitized payload. |
| `src/content/content.js` | Isolated content script; merges that payload with live DOM scraping, computes metrics, drives the UI, re-runs on SPA navigation. |
| `src/content/ui.js` | Renders the panels inside a Shadow DOM (YouTube's CSS can't leak in). |
| `src/content/badges.js` | Thumbnail outlier/sub badges via debounced Mutation + Intersection observers (perf-safe). |
| `src/content/masthead.js` | The optional top-bar "my channel" stat strip. |
| `src/content/export.js` | Builds the AI-ready channel dossier (Markdown + JSON) and downloads it. |
| `src/lib/cards.js` | Parses video cards on any surface (legacy renderers **and** the new lockup-view-model). |
| `src/lib/outlier.js`, `src/lib/estimate.js` | Outlier multiplier/brackets; revenue + monetization estimates. |
| `src/lib/format.js`, `src/lib/seo.js` | Number formatting and the metadata-hygiene model. |
| `src/background/service_worker.js` | Autocomplete, Data API (channel/videos/subs), best-effort transcripts. |
| `src/popup/`, `src/options/` | Toolbar popup and settings page. |

## Permissions

- `storage` — save your settings and API key
- `activeTab`, `clipboardWrite` — read the current tab on click, copy tags/keywords
- Host access to `youtube.com`, `i.ytimg.com` (thumbnail download),
  `suggestqueries.google.com` (autocomplete), `www.googleapis.com` (Data API).
  No analytics, no remote servers of our own.

## Data sources, estimates & honesty

TubeIQ's pitch is being the *honest* tool. Specifically:

- **No fake numbers.** We don't show invented "search volume" or imply our
  metadata score predicts ranking. Anything estimated (revenue, monetization,
  7-day views) is shown as a labeled range/inference, never a hard fact.
- **Revenue** = views × a niche RPM band — an estimate of ad revenue only.
- **Monetization** is *inferred* from public signals (Join button, Super Thanks,
  store, ads, size thresholds). YouTube removed the old public flag in 2023, so
  no tool can know for sure — we say "likely / possibly / unknown".
- **Outlier score** uses views on the page and the channel's median; rounded
  card counts make it approximate (shown to 1 decimal).
- **Transcripts** use YouTube's public caption tracks. Some videos have none, and
  YouTube increasingly restricts the caption endpoint, so bulk transcript export
  is best-effort. The compliant, reliable path for full channel data is the
  **Data API key**; the InnerTube transcript fallback is provided for convenience
  and is best reserved for personal use. (Reading on-page data, as overlay tools
  do, is the default and needs no key.)

## Notes & limits

- YouTube changes its DOM often; scraped fallbacks (likes/comments when no API
  key) use several selectors but may occasionally miss. The API key path is
  resilient.
- Comment counts load lazily — if "—" shows, scroll to the comments once.
- This is an independent project and is not affiliated with vidIQ or YouTube.

## Regenerate icons

```bash
cd icons && python3 gen_icons.py   # needs Pillow: pip install pillow
```
