import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const ENTRIES_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_entries.sql",
    ownedTables: ["entries", "entry_translations"],
    sql: `CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  slug TEXT NOT NULL,
  type TEXT DEFAULT 'post' NOT NULL,
  status TEXT DEFAULT 'draft' NOT NULL,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  cover_image TEXT,
  pinned INTEGER DEFAULT 0 NOT NULL,
  listed INTEGER DEFAULT 1 NOT NULL,
  published_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS entries_slug_unique ON entries (slug);
CREATE INDEX IF NOT EXISTS entries_feed_idx ON entries (type, status, listed, pinned, published_at);
CREATE INDEX IF NOT EXISTS entries_author_idx ON entries (author_id);
CREATE TABLE IF NOT EXISTS entry_translations (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  locale TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT DEFAULT '' NOT NULL,
  ai_summary TEXT,
  content_md TEXT DEFAULT '' NOT NULL,
  rendered_html TEXT DEFAULT '' NOT NULL,
  toc_json TEXT DEFAULT '[]' NOT NULL,
  features_json TEXT DEFAULT '{"hasCode":false,"hasMath":false,"hasMermaid":false,"hasImages":false}' NOT NULL,
  render_version INTEGER DEFAULT 1 NOT NULL,
  render_mode TEXT DEFAULT 'edge-fallback' NOT NULL,
  plain_text TEXT DEFAULT '' NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS entry_translations_entry_locale_unique ON entry_translations (entry_id, locale);
CREATE INDEX IF NOT EXISTS entry_translations_locale_idx ON entry_translations (locale);
CREATE INDEX IF NOT EXISTS entry_translations_render_state_idx ON entry_translations (render_mode, render_version, entry_id);
CREATE INDEX IF NOT EXISTS entry_translations_render_version_idx ON entry_translations (render_version, entry_id);
CREATE INDEX IF NOT EXISTS entry_translations_entry_order_idx ON entry_translations (entry_id, sort_order, id);`,
  },
  {
    name: "0002_entry_password.sql",
    ownedTables: ["entries"],
    sql: `ALTER TABLE entries ADD COLUMN password_hash TEXT;
ALTER TABLE entries ADD COLUMN password_hint TEXT;`,
  },
];

export default ENTRIES_MIGRATIONS;
