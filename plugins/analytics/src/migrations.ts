import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const ANALYTICS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_analytics.sql",
    ownedTables: ["entry_stats"],
    sql: `CREATE TABLE IF NOT EXISTS entry_stats (
  entry_id INTEGER PRIMARY KEY NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  pv INTEGER DEFAULT 0 NOT NULL,
  hll_data TEXT DEFAULT '' NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);`,
  },
  {
    name: "0002_analytics_perf_indexes.sql",
    ownedTables: ["entry_stats"],
    sql: `CREATE INDEX IF NOT EXISTS entry_stats_pv_idx ON entry_stats (pv DESC);`,
  },
  {
    name: "0003_drop_entry_stats_pv_idx.sql",
    ownedTables: ["entry_stats"],
    sql: `DROP INDEX IF EXISTS entry_stats_pv_idx;`,
  },
];

export default ANALYTICS_MIGRATIONS;
