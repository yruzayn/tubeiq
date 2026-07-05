/* TubeIQ VPH backend — Cloudflare Worker + D1.

   Measures MEASURED recent VPH (views-per-hour now) by storing a time-series of
   public view counts and diffing two points — the way vidIQ does it.

   DEMAND-DRIVEN coverage (no random seeding): the extension, running in the user's
   logged-in YouTube session, sends the channels the user actually cares about —
   their subscriptions + the channels in their home feed — to POST /track. Each
   tracked channel's uploads are discovered via free RSS, then snapshotted on a
   2h-then-6h cadence: the 2nd snapshot comes ~2h after the first (a quick first
   VPH), and every ~6h thereafter (stable). This keeps coverage 100% relevant and
   tiny, so frequent refresh fits the free tier.

   Stores only public {videoId, viewCount, ts} + channel IDs. No accounts, no
   personal data — the extension calls this anonymously (no login).

   Endpoints:
     POST /track          { channels:[UC...] }   register the user's relevant channels
     POST /snapshot       { items:[{v,n}] }       crowdsource view counts the user sees
     POST /vph            { ids:[videoId] }        -> measured recent VPH
     POST /seed-channels  { token, ids:[UC...] }   admin bulk seed (optional)
     GET  /stats
     GET  /health */

const RSS_PER_TICK = 20;        // channels RSS-discovered per cron tick
const SNAP_CALLS_PER_TICK = 2;  // videos.list calls per tick (×50 IDs)
const RSS_KEEP = 15;            // newest uploads kept per channel
const RSS_FRESH_H = 24;         // don't re-pull a channel's RSS more than once per this many hours
const FIRST_GAP_H = 1;          // hours until the 2nd snapshot → quick first VPH
const STEADY_GAP_H = 6;         // hours between snapshots once a video has a measured VPH
const CHAN_REFRESH_H = 6;       // hours between channel TOTAL-view snapshots (for "views gained")

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};
const json = (o, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { "Content-Type": "application/json", ...CORS } });

const now = () => Math.floor(Date.now() / 1000);
const VID = /^[\w-]{11}$/;
const UC = /^UC[\w-]{22}$/;

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    try {
      if (url.pathname === "/health") return json({ ok: true });
      if (url.pathname === "/stats" && req.method === "GET") return await stats(env);
      if (url.pathname === "/track" && req.method === "POST") return await track(req, env);
      if (url.pathname === "/snapshot" && req.method === "POST") return await snapshot(req, env);
      if (url.pathname === "/vph" && req.method === "POST") return await vph(req, env);
      if (url.pathname === "/channel-views" && req.method === "POST") return await channelViews(req, env);
      if (url.pathname === "/seed-channels" && req.method === "POST") return await seedChannels(req, env);
    } catch (e) {
      return json({ error: String((e && e.message) || e) }, 500);
    }
    return json({ error: "not found" }, 404);
  },
  async scheduled(event, env, ctx) {
    const c = String(event.cron);
    if (c.startsWith("*/3")) ctx.waitUntil(discoverRss(env));
    else if (c.startsWith("7")) ctx.waitUntil(channelSnap(env)); // "7,37 * * * *"
    else ctx.waitUntil(snapshotTracked(env));                    // "*/2 * * * *"
  },
};

/* POST /track { channels:[UC...] } — the user's subscriptions + home-feed channels.
   No token: it only registers public channel IDs the user is interested in. */
async function track(req, env) {
  const body = await req.json().catch(() => ({}));
  const ids = Array.isArray(body.channels) ? [...new Set(body.channels.filter((x) => UC.test(String(x))))].slice(0, 400) : [];
  const t = now();
  const stmts = ids.map((id) =>
    env.DB.prepare(
      "INSERT INTO channel(channel_id, added, last_rss, priority) VALUES(?1, ?2, 0, 1) " +
      "ON CONFLICT(channel_id) DO UPDATE SET priority=1"
    ).bind(id, t)
  );
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return json({ ok: true, tracked: ids.length });
}

/* POST /snapshot { items:[{v,n}] } — crowdsourced view counts the overlay sees.
   Marks the video relevant (priority=1) and due now (next_snap defaults 0). */
async function snapshot(req, env) {
  const body = await req.json().catch(() => ({}));
  const items = Array.isArray(body.items) ? body.items.slice(0, 80) : [];
  const t = now();
  const stmts = [];
  let kept = 0;
  for (const it of items) {
    const v = String((it && it.v) || "");
    const n = parseInt(it && it.n, 10);
    if (!VID.test(v) || !(n >= 1)) continue; // 0/NaN = a parse error; a real video has views
    kept++;
    stmts.push(
      env.DB.prepare(
        "INSERT INTO video(video_id, last_seen, priority) VALUES(?1, ?2, 1) " +
        "ON CONFLICT(video_id) DO UPDATE SET last_seen=?2, priority=1"
      ).bind(v, t)
    );
    stmts.push(
      env.DB.prepare(
        "INSERT INTO snap(video_id, views, ts) SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM snap WHERE video_id=?1 AND ts > ?3 - 3600)"
      ).bind(v, n, t)
    );
  }
  if (stmts.length) await env.DB.batch(stmts);
  return json({ ok: true, stored: kept });
}

/* POST /vph { ids:[videoId] } -> measured recent VPH per video.
   MIN_GAP=5h: prefers a ≥5h-old prev point (a clean recent window given the 6h
   steady cadence); falls back to the oldest point (so the 2h-apart first pair
   still yields an early VPH). */
async function vph(req, env) {
  const body = await req.json().catch(() => ({}));
  const ids = Array.isArray(body.ids) ? body.ids.filter((v) => VID.test(v)).slice(0, 80) : [];
  const out = {};
  const MIN_GAP = 5 * 3600;
  for (const v of ids) {
    const res = await env.DB.prepare("SELECT views, ts FROM snap WHERE video_id=?1 ORDER BY ts DESC LIMIT 40").bind(v).all();
    const r = (res && res.results) || [];
    const latest = r[0];
    if (!latest || !(latest.views >= 1)) { out[v] = { basis: "building" }; continue; }
    // Pick the newest snapshot that is ≥5h old AND a SANE baseline — skip junk points
    // (views<1 = a parse error, views>latest = non-monotonic). A bad 0-baseline over a
    // short window was making the delta ≈ total views → absurd VPH (e.g. 4.2M/hr).
    let prev = null;
    for (let i = 1; i < r.length; i++) {
      const s = r[i];
      if (!(s.views >= 1) || s.views > latest.views) continue;
      if (latest.ts - s.ts >= MIN_GAP) { prev = s; break; }
    }
    if (!prev) { out[v] = { basis: "building" }; continue; } // no real ≥5h baseline yet → lifetime avg shows
    const dt = latest.ts - prev.ts;
    const dv = latest.views - prev.views;
    out[v] = { vph: Math.round((dv / (dt / 3600)) * 100) / 100, win: Math.round(dt / 3600), basis: "measured" };
  }
  return json({ vph: out });
}

/* POST /seed-channels { token, ids:[UC...] } — admin bulk seed (kept for ops). */
async function seedChannels(req, env) {
  const body = await req.json().catch(() => ({}));
  if (!env.ADMIN_TOKEN || body.token !== env.ADMIN_TOKEN) return json({ error: "unauthorized" }, 403);
  const ids = Array.isArray(body.ids) ? body.ids.filter((x) => UC.test(String(x))) : [];
  const t = now();
  const stmts = ids.map((id) =>
    env.DB.prepare("INSERT INTO channel(channel_id, added, last_rss) VALUES(?1, ?2, 0) ON CONFLICT(channel_id) DO NOTHING").bind(id, t)
  );
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return json({ ok: true, added: ids.length });
}

async function stats(env) {
  const q = (sql) => env.DB.prepare(sql).first().then((r) => (r ? Object.values(r)[0] : 0)).catch(() => 0);
  const [channels, tracked, videos, snaps, measurable] = await Promise.all([
    q("SELECT COUNT(*) FROM channel"),
    q("SELECT COUNT(*) FROM channel WHERE priority=1"),
    q("SELECT COUNT(*) FROM video"),
    q("SELECT COUNT(*) FROM snap"),
    q("SELECT COUNT(*) FROM (SELECT video_id FROM snap GROUP BY video_id HAVING COUNT(*) >= 2)"),
  ]);
  return json({ channels, trackedChannels: tracked, videos, snaps, videosWithMeasuredVph: measurable });
}

/* Discovery: pull each due channel's free RSS feed; new uploads inherit the
   channel's priority and are due immediately (next_snap=0). */
async function discoverRss(env) {
  const t = now();
  const res = await env.DB.prepare(
    "SELECT channel_id, priority FROM channel WHERE last_rss < ?1 - ?2*3600 ORDER BY priority DESC, last_rss ASC LIMIT ?3"
  ).bind(t, RSS_FRESH_H, RSS_PER_TICK).all();
  const chans = (res && res.results) || [];
  for (const c of chans) {
    const ch = c.channel_id, prio = c.priority || 0;
    let xml = "";
    try {
      const r = await fetch("https://www.youtube.com/feeds/videos.xml?channel_id=" + ch);
      if (r.ok) xml = await r.text();
    } catch (e) {}
    const stmts = [env.DB.prepare("UPDATE channel SET last_rss=?2 WHERE channel_id=?1").bind(ch, t)];
    if (xml) {
      const entries = xml.split("<entry>").slice(1, RSS_KEEP + 1);
      for (const e of entries) {
        const v = (e.match(/<yt:videoId>([\w-]{11})<\/yt:videoId>/) || [])[1];
        if (!v) continue;
        const pm = (e.match(/<published>([^<]+)<\/published>/) || [])[1];
        const pub = pm ? Math.floor(Date.parse(pm) / 1000) || null : null;
        stmts.push(env.DB.prepare(
          "INSERT INTO video(video_id, channel_id, published, last_seen, priority, next_snap) VALUES(?1,?2,?3,?4,?5,0) " +
          "ON CONFLICT(video_id) DO NOTHING"
        ).bind(v, ch, pub, t, prio));
      }
    }
    await env.DB.batch(stmts);
  }
}

/* Snapshot: pick videos that are DUE (next_snap <= now), priority first. Insert a
   snap and reschedule: 1st snapshot → 2nd due in FIRST_GAP_H; thereafter STEADY_GAP_H. */
async function snapshotTracked(env) {
  if (!env.YT_API_KEY) return;
  const t = now();
  const want = SNAP_CALLS_PER_TICK * 50;
  const res = await env.DB.prepare(
    "SELECT video_id FROM video WHERE next_snap <= ?1 ORDER BY priority DESC, next_snap ASC LIMIT ?2"
  ).bind(t, want).all();
  const ids = ((res && res.results) || []).map((x) => x.video_id);
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const u = "https://www.googleapis.com/youtube/v3/videos?part=statistics&id=" + batch.join(",") + "&key=" + env.YT_API_KEY;
    const data = await fetch(u).then((r) => r.json()).catch(() => null);
    if (!data || !data.items) continue;
    const stmts = [];
    for (const item of data.items) {
      const n = parseInt(item.statistics && item.statistics.viewCount, 10);
      if (!(n >= 1)) continue;
      stmts.push(env.DB.prepare("INSERT INTO snap(video_id, views, ts) VALUES(?1,?2,?3)").bind(item.id, n, t));
      // reschedule: snap_count 0 → this is the 1st → 2nd due in FIRST_GAP_H; else STEADY_GAP_H
      stmts.push(env.DB.prepare(
        "UPDATE video SET snap_count=snap_count+1, last_seen=?2, " +
        "next_snap = ?2 + (CASE WHEN snap_count < 1 THEN ?3 ELSE ?4 END) WHERE video_id=?1"
      ).bind(item.id, t, FIRST_GAP_H * 3600, STEADY_GAP_H * 3600));
    }
    if (stmts.length) await env.DB.batch(stmts);
  }
}

/* POST /channel-views { ids:[UC...] } -> per channel { gained, days, basis }.
   Measured view gain over the longest available window up to 7 days, from the
   channel TOTAL-view time-series (chan_snap). basis: "measured" | "building". */
async function channelViews(req, env) {
  const body = await req.json().catch(() => ({}));
  const ids = Array.isArray(body.ids) ? body.ids.filter((x) => UC.test(String(x))).slice(0, 50) : [];
  const out = {};
  const TARGET = 7 * 86400, MIN = 12 * 3600;
  for (const id of ids) {
    const res = await env.DB.prepare("SELECT views, ts FROM chan_snap WHERE channel_id=?1 ORDER BY ts DESC LIMIT 60").bind(id).all();
    const r = (res && res.results) || [];
    if (r.length < 2) { out[id] = { basis: "building" }; continue; }
    const latest = r[0];
    let prev = null;
    for (let i = 1; i < r.length; i++) if (latest.ts - r[i].ts >= TARGET) { prev = r[i]; break; }
    if (!prev) prev = r[r.length - 1]; // best available if we don't have a 7-day-old point yet
    const dt = latest.ts - prev.ts;
    if (dt < MIN) { out[id] = { basis: "building" }; continue; } // need ≥12h span for a meaningful number
    out[id] = { gained: Math.max(0, latest.views - prev.views), days: Math.round((dt / 86400) * 10) / 10, basis: "measured" };
  }
  return json({ stats: out });
}

/* Cron ("7,37 …"): snapshot tracked channels' TOTAL view counts via channels.list
   (1 quota unit per 50 channels) so /channel-views can compute real "views gained". */
async function channelSnap(env) {
  if (!env.YT_API_KEY) return;
  const t = now();
  const res = await env.DB.prepare(
    "SELECT channel_id FROM channel WHERE next_csnap <= ?1 ORDER BY priority DESC, next_csnap ASC LIMIT 200"
  ).bind(t).all();
  const ids = ((res && res.results) || []).map((x) => x.channel_id);
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const u = "https://www.googleapis.com/youtube/v3/channels?part=statistics&id=" + batch.join(",") + "&key=" + env.YT_API_KEY;
    const data = await fetch(u).then((r) => r.json()).catch(() => null);
    const stmts = [];
    if (data && data.items) for (const item of data.items) {
      const n = parseInt(item.statistics && item.statistics.viewCount, 10);
      if (n >= 0) stmts.push(env.DB.prepare("INSERT INTO chan_snap(channel_id, views, ts) VALUES(?1,?2,?3)").bind(item.id, n, t));
    }
    // reschedule the whole batch (even ids the API dropped) so a dead channel can't stall the queue
    for (const id of batch) stmts.push(env.DB.prepare("UPDATE channel SET next_csnap=?2 WHERE channel_id=?1").bind(id, t + CHAN_REFRESH_H * 3600));
    if (stmts.length) await env.DB.batch(stmts);
  }
}
