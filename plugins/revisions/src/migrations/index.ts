import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const REVISIONS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_revisions.sql",
    ownedTables: ["entry_revisions"],
    sql: `CREATE TABLE IF NOT EXISTS entry_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  locale TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL,
  author_id INTEGER,
  reason TEXT NOT NULL DEFAULT 'save',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entry_revisions_entry_locale_created
  ON entry_revisions (entry_id, locale, created_at DESC, id DESC);`,
  },
  {
    name: "0002_revisions_entry_created_idx.sql",
    ownedTables: ["entry_revisions"],
    sql: `CREATE INDEX IF NOT EXISTS idx_entry_revisions_entry_created
  ON entry_revisions (entry_id, created_at DESC, id DESC);`,
  },
];

export default REVISIONS_MIGRATIONS;
