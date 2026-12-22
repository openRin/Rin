import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const ANALYTICS_INSIGHTS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_analytics_insights.sql",
    ownedTables: ["analytics_buckets"],
    sql: `CREATE TABLE IF NOT EXISTS analytics_buckets (
  tier INTEGER NOT NULL,
  dimension INTEGER NOT NULL,
  bucket_ts INTEGER NOT NULL,
  metric INTEGER NOT NULL,
  dim_key TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tier, dimension, bucket_ts, metric, dim_key)
);`,
  },
  {
    name: "0002_analytics_compact_storage.sql",
    ownedTables: ["analytics_events", "analytics_dict", "analytics_rollups"],
    sql: `CREATE TABLE IF NOT EXISTS analytics_events (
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
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
) WITHOUT ROWID;`,
  },
  {
    name: "0004_drop_analytics_events_ts_idx.sql",
    ownedTables: ["analytics_events"],
    sql: `DROP INDEX IF EXISTS analytics_events_ts_idx;`,
  },
];

export default ANALYTICS_INSIGHTS_MIGRATIONS;
