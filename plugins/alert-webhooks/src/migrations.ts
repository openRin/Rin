import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const ALERT_WEBHOOKS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_alert_webhooks.sql",
    ownedTables: ["alert_channels", "alert_deliveries"],
    sql: `CREATE TABLE IF NOT EXISTS alert_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  name TEXT NOT NULL,
  webhook_url TEXT NOT NULL,
  secret TEXT DEFAULT '' NOT NULL,
  events TEXT DEFAULT 'incident:opened,incident:resolved' NOT NULL,
  enabled INTEGER DEFAULT 1 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE TABLE IF NOT EXISTS alert_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  channel_id INTEGER NOT NULL REFERENCES alert_channels(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL,
  http_status INTEGER,
  error TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS alert_deliveries_channel_idx ON alert_deliveries (channel_id, id DESC);`,
  },
];

export default ALERT_WEBHOOKS_MIGRATIONS;
