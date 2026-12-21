CREATE TABLE IF NOT EXISTS analytics_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  metric INTEGER NOT NULL,
  path TEXT NOT NULL,
  region TEXT NOT NULL,
  ip TEXT NOT NULL,
  referer TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS analytics_events_ts_idx ON analytics_events (ts);

CREATE TABLE IF NOT EXISTS analytics_dict (
  id INTEGER PRIMARY KEY,
  dim INTEGER NOT NULL,
  val TEXT NOT NULL,
  UNIQUE(dim, val)
);

CREATE TABLE IF NOT EXISTS analytics_rollups (
  tier INTEGER NOT NULL,
  bucket_ts INTEGER NOT NULL,
  visits INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  payload BLOB NOT NULL,
  PRIMARY KEY (tier, bucket_ts)
) WITHOUT ROWID;
