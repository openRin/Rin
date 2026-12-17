import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const INCIDENTS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_incidents.sql",
    ownedTables: ["status_incidents", "status_incident_updates"],
    sql: `CREATE TABLE IF NOT EXISTS status_incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  title TEXT NOT NULL,
  severity TEXT DEFAULT 'major' NOT NULL,
  status TEXT DEFAULT 'investigating' NOT NULL,
  source TEXT DEFAULT 'manual' NOT NULL,
  monitor_slug TEXT,
  summary TEXT DEFAULT '' NOT NULL,
  reporter_email TEXT,
  started_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  resolved_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS status_incidents_status_idx ON status_incidents (status, started_at DESC);
CREATE INDEX IF NOT EXISTS status_incidents_monitor_idx ON status_incidents (monitor_slug, status);
CREATE TABLE IF NOT EXISTS status_incident_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  incident_id INTEGER NOT NULL REFERENCES status_incidents(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS status_incident_updates_inc_idx ON status_incident_updates (incident_id, id ASC);`,
  },
];

export default INCIDENTS_MIGRATIONS;
