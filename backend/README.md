# TubeIQ VPH backend

Measured **recent VPH** (views-per-hour *right now*) for YouTube videos — the way
vidIQ does it, by storing view counts over time and diffing two points. A browser
extension can only read one number per page load, so the real velocity has to be
measured server-side.

Runs on **Cloudflare Workers + D1** (free tiers cover an indie tool). Stores only
`{videoId, viewCount, timestamp}` and seed channel IDs — no accounts, no personal data.

## How it works — three jobs
1. **Crowdsource** — the extension POSTs view counts it sees while you browse (`/snapshot`). Free, instant seeding of the videos people actually look at.
2. **Discover** — a cron pulls each *seed channel's* free RSS feed (`youtube.com/feeds/videos.xml?channel_id=UC…`) to find its newest uploads. **No API quota.** This is what makes a channel accurate *before* you ever visit it.
3. **Snapshot** — a cron re-fetches tracked videos' stats via the YouTube Data API (`videos.list?part=statistics`, 50 IDs per quota unit), building the time-series.

Two points for a video → a **measured** VPH. The extension asks `/vph`; until a 2nd
point exists it shows `building`.

> **Why this beats waiting for users:** VPH needs only 2 snapshots ~24h apart — NOT
> years of history (view counts are still exact from the free API). Seeding real
> channel IDs + RSS discovery means the backend pre-warms the channels people look up,
> so first-time visits are accurate. Coverage grows automatically.

## Deploy (≈15 min)

Prereqs: a free [Cloudflare](https://dash.cloudflare.com/sign-up) account + Node.
`npm i -g wrangler && wrangler login`.

```bash
cd backend

# 1. Create the D1 database → paste the printed database_id into wrangler.toml
wrangler d1 create tubeiq_vph

# 2. Create the tables
wrangler d1 execute tubeiq_vph --remote --file=schema.sql

# 3. Secrets: a free YouTube Data API key (snapshot cron) + any random admin token
wrangler secret put YT_API_KEY      # Google Cloud Console → enable "YouTube Data API v3" → API key
wrangler secret put ADMIN_TOKEN     # e.g. `openssl rand -hex 16` — gates /seed-channels

# 4. Ship it
wrangler deploy
```

`wrangler deploy` prints your URL, e.g. `https://tubeiq-vph.<you>.workers.dev`.

```bash
# 5. Seed real channel IDs (Wikidata ≈148k, free, automatic). Optionally add a local
#    file of UC… IDs (e.g. from the YouNiverse dump) with --file ids.txt
BACKEND=https://tubeiq-vph.<you>.workers.dev ADMIN_TOKEN=<your-token> \
  node seed/load-seeds.mjs
```

Then paste the Worker URL into the extension: **TubeIQ options → VPH backend URL**.
The crons begin discovering uploads + snapshotting; VPH fills in as the time-series
builds. Check coverage anytime: `curl https://…workers.dev/stats`.

## Endpoints
| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/snapshot` | `{items:[{v,n}]}` | `{ok, stored}` |
| POST | `/vph` | `{ids:[videoId]}` | `{vph:{videoId:{vph, win, basis}}}` |
| POST | `/seed-channels` | `{token, ids:[UC…]}` | `{ok, added}` |
| GET | `/stats` | — | `{channels, videos, snaps, videosWithMeasuredVph}` |
| GET | `/health` | — | `{ok:true}` |

`basis`: `measured` (real, from two points) · `building` (need a 2nd point yet).

## Scaling — free vs paid
The config block at the top of `src/index.js` (`RSS_PER_TICK`, `SNAP_CALLS_PER_TICK`)
is tuned for the **free tier** (≈35–40k videos tracked twice daily — the most-looked-up
recent uploads). To cover **250k+**, switch to the **Workers Paid plan ($5/mo)** —
1000 subrequests/invocation + far higher D1 write limits — and raise those constants.

- Workers free: 100k req/day. D1 free: 5 GB + 100k writes/day (the binding limit → ~40k videos).
- YouTube Data API free: 10k units/day = 500k video-stats/day. **Never shard multiple keys/projects for one use case — it's a ToS violation that can ban your account.**
- Prune old snapshots to keep D1 small:
  `wrangler d1 execute tubeiq_vph --remote --command "DELETE FROM snap WHERE ts < strftime('%s','now')-90*86400"`
