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
  {
    name: "0003_entry_pinned_at.sql",
    ownedTables: ["entries"],
    sql: `ALTER TABLE entries ADD COLUMN pinned_at TEXT;
UPDATE entries SET pinned_at = COALESCE(updated_at, published_at, created_at) WHERE pinned = 1 AND pinned_at IS NULL;
UPDATE entries SET pinned_at = NULL WHERE pinned = 0 AND pinned_at IS NOT NULL;`,
  },
  {
    name: "0004_entries_perf_indexes.sql",
    ownedTables: ["entries", "entry_translations"],
    sql: `UPDATE entries SET pinned_at = COALESCE(updated_at, published_at, created_at) WHERE pinned = 1 AND pinned_at IS NULL;
UPDATE entries SET pinned_at = NULL WHERE pinned = 0 AND pinned_at IS NOT NULL;
DROP INDEX IF EXISTS entry_translations_render_state_idx;
DROP INDEX IF EXISTS entry_translations_locale_idx;
DROP INDEX IF EXISTS entries_feed_idx;
DROP INDEX IF EXISTS entries_feed_pinned_at_idx;
DROP INDEX IF EXISTS entry_translations_entry_order_idx;
CREATE INDEX IF NOT EXISTS entries_public_feed_idx ON entries (type, pinned DESC, pinned_at DESC, published_at DESC, id DESC) WHERE status = 'published' AND listed = 1;
CREATE INDEX IF NOT EXISTS entries_admin_order_idx ON entries (pinned DESC, pinned_at DESC, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS entries_admin_type_status_order_idx ON entries (type, status, pinned DESC, pinned_at DESC, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS entry_translations_entry_order_idx ON entry_translations (entry_id, sort_order, id, locale);
CREATE VIEW IF NOT EXISTS v_public_listed_entries AS
SELECT e.* FROM entries e
WHERE e.status = 'published' AND e.listed = 1
  AND (e.published_at IS NULL OR e.published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`,
  },
  {
    name: "0005_entry_embeds.sql",
    ownedTables: ["entry_embeds"],
    sql: `CREATE TABLE IF NOT EXISTS entry_embeds (
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  embed_type TEXT NOT NULL,
  embed_key TEXT NOT NULL,
  PRIMARY KEY (entry_id, embed_type, embed_key)
);
CREATE INDEX IF NOT EXISTS idx_entry_embeds_lookup ON entry_embeds (embed_type, embed_key, entry_id);`,
  },
  {
    name: "0006_entry_raw_html.sql",
    ownedTables: ["entries"],
    sql: `ALTER TABLE entries ADD COLUMN allow_raw_html INTEGER DEFAULT 0 NOT NULL;`,
  },
];

export default ENTRIES_MIGRATIONS;
