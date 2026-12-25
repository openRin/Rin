import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const MOMENTS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_moments.sql",
    ownedTables: ["moments"],
    sql: `CREATE TABLE IF NOT EXISTS moments (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_md TEXT NOT NULL,
  rendered_html TEXT NOT NULL,
  media_json TEXT DEFAULT '[]' NOT NULL,
  translations_json TEXT DEFAULT '{}' NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS moments_created_at_idx ON moments (created_at);`,
  },
  {
    name: "0002_moments_perf_indexes.sql",
    ownedTables: ["moments"],
    sql: `CREATE INDEX IF NOT EXISTS moments_author_id_idx ON moments (author_id);`,
  },
  {
    name: "0003_moment_render_version.sql",
    ownedTables: ["moments"],
    sql: `ALTER TABLE moments ADD COLUMN render_version INTEGER DEFAULT 0 NOT NULL;
CREATE INDEX IF NOT EXISTS moments_render_version_idx ON moments (render_version, id);`,
  },
];

export default MOMENTS_MIGRATIONS;
