import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const MEDIA_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_media.sql",
    ownedTables: ["media_assets", "media_variants", "media_references"],
    sql: `CREATE TABLE IF NOT EXISTS media_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  key TEXT NOT NULL,
  url TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  storage_backend TEXT NOT NULL,
  uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS media_assets_key_unique ON media_assets (key);
CREATE INDEX IF NOT EXISTS media_assets_uploader_idx ON media_assets (uploader_id);
CREATE INDEX IF NOT EXISTS media_assets_url_idx ON media_assets (url);
CREATE TABLE IF NOT EXISTS media_variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  asset_id INTEGER NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
  preset TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  key TEXT NOT NULL,
  url TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS media_variants_asset_preset_unique ON media_variants (asset_id, preset);
CREATE INDEX IF NOT EXISTS media_variants_asset_idx ON media_variants (asset_id);
CREATE TABLE IF NOT EXISTS media_references (
  media_key TEXT NOT NULL,
  ref_kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL DEFAULT 0,
  ref_label TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (media_key, ref_kind, ref_id)
);
CREATE INDEX IF NOT EXISTS media_references_ref_idx ON media_references (ref_kind, ref_id);`,
  },
  {
    name: "0002_media_blurhash.sql",
    ownedTables: ["media_assets"],
    sql: `ALTER TABLE media_assets ADD COLUMN blurhash TEXT DEFAULT '' NOT NULL;`,
  },
];

export default MEDIA_MIGRATIONS;
