-- TubeIQ VPH backend — D1 schema (demand-driven). No personal data.

-- The time-series: two points for a video = a measured VPH.
CREATE TABLE IF NOT EXISTS snap (
  video_id TEXT    NOT NULL,
  views    INTEGER NOT NULL,
  ts       INTEGER NOT NULL   -- unix seconds
);
CREATE INDEX IF NOT EXISTS idx_snap_vid_ts ON snap(video_id, ts DESC);

-- Videos we track. next_snap = when this video is next due for a snapshot (0 = now);
-- snap_count = how many cron snapshots taken (drives the 2h-then-6h cadence);
-- priority = 1 for videos on channels the user actually tracks (subs / home feed).
CREATE TABLE IF NOT EXISTS video (
  video_id   TEXT PRIMARY KEY,
  channel_id TEXT,
  published  INTEGER,
  last_seen  INTEGER NOT NULL,
  priority   INTEGER NOT NULL DEFAULT 0,
  snap_count INTEGER NOT NULL DEFAULT 0,
  next_snap  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_video_due ON video(priority DESC, next_snap ASC);

-- Channels we track. priority=1 = the user explicitly tracks it (subscription / home feed).
CREATE TABLE IF NOT EXISTS channel (
  channel_id TEXT PRIMARY KEY,
  added      INTEGER NOT NULL,
  last_rss   INTEGER NOT NULL DEFAULT 0,
  priority   INTEGER NOT NULL DEFAULT 0,
  next_csnap INTEGER NOT NULL DEFAULT 0   -- when this channel's TOTAL views are next due
);
CREATE INDEX IF NOT EXISTS idx_channel_rss ON channel(priority DESC, last_rss ASC);

-- Channel TOTAL-view time-series (for "views gained" — two points = a real gain).
CREATE TABLE IF NOT EXISTS chan_snap (
  channel_id TEXT    NOT NULL,
  views      INTEGER NOT NULL,
  ts         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chansnap ON chan_snap(channel_id, ts DESC);
