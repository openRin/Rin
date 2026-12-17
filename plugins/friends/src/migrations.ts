import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const FRIENDS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_friends.sql",
    ownedTables: ["friends"],
    sql: `CREATE TABLE IF NOT EXISTS friends (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  name TEXT NOT NULL,
  description TEXT DEFAULT '' NOT NULL,
  avatar_url TEXT NOT NULL,
  site_url TEXT NOT NULL,
  rss_url TEXT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status TEXT DEFAULT 'pending' NOT NULL,
  health_status TEXT DEFAULT 'unknown' NOT NULL,
  last_checked_at TEXT,
  sort_order INTEGER DEFAULT 0 NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS friends_status_order_idx ON friends (status, sort_order, created_at);`,
  },
];

export default FRIENDS_MIGRATIONS;
