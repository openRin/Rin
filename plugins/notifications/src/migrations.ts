import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const NOTIFICATIONS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_notifications.sql",
    ownedTables: ["notification_channels"],
    sql: `CREATE TABLE IF NOT EXISTS notification_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  name TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  enabled INTEGER DEFAULT 1 NOT NULL,
  events_json TEXT DEFAULT '["*"]' NOT NULL,
  config_json TEXT DEFAULT '{}' NOT NULL,
  templates_json TEXT DEFAULT '{}' NOT NULL,
  last_status TEXT,
  last_error TEXT,
  last_sent_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS notification_channels_provider_idx ON notification_channels (provider_id);
CREATE INDEX IF NOT EXISTS notification_channels_enabled_idx ON notification_channels (enabled);`,
  },
];

export default NOTIFICATIONS_MIGRATIONS;
