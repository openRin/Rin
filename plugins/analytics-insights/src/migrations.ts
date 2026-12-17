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
];

export default ANALYTICS_INSIGHTS_MIGRATIONS;
