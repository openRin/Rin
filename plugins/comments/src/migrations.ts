import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const COMMENTS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_comments.sql",
    ownedTables: ["comments"],
    sql: `CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  parent_id INTEGER,
  guest_name TEXT DEFAULT '' NOT NULL,
  guest_email TEXT DEFAULT '' NOT NULL,
  guest_website TEXT DEFAULT '' NOT NULL,
  content TEXT NOT NULL,
  status TEXT DEFAULT 'approved' NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_entry_status_idx ON comments (entry_id, status, created_at);
CREATE INDEX IF NOT EXISTS comments_created_at_idx ON comments (created_at DESC);`,
  },
];

export default COMMENTS_MIGRATIONS;
