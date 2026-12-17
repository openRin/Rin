import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const MONITORS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_monitors.sql",
    ownedTables: ["status_monitors", "status_checks"],
    sql: `CREATE TABLE IF NOT EXISTS status_monitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  method TEXT DEFAULT 'GET' NOT NULL,
  expected_status INTEGER DEFAULT 200 NOT NULL,
  timeout_ms INTEGER DEFAULT 5000 NOT NULL,
  interval_sec INTEGER DEFAULT 60 NOT NULL,
  group_name TEXT DEFAULT 'Core' NOT NULL,
  enabled INTEGER DEFAULT 1 NOT NULL,
  status TEXT DEFAULT 'unknown' NOT NULL,
  last_latency_ms INTEGER,
  last_status_code INTEGER,
  last_error TEXT,
  last_checked_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS status_monitors_enabled_idx ON status_monitors (enabled, group_name, id);
CREATE TABLE IF NOT EXISTS status_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  monitor_id INTEGER NOT NULL REFERENCES status_monitors(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  status_code INTEGER,
  latency_ms INTEGER NOT NULL,
  error TEXT,
  checked_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS status_checks_monitor_time_idx ON status_checks (monitor_id, id DESC);`,
  },
];

export default MONITORS_MIGRATIONS;
