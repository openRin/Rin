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
  {
    name: "0003_media_perf_indexes.sql",
    ownedTables: ["media_assets", "media_variants"],
    sql: `ALTER TABLE media_assets ADD COLUMN width INTEGER;
ALTER TABLE media_assets ADD COLUMN height INTEGER;
DROP INDEX IF EXISTS media_variants_asset_idx;
DROP INDEX IF EXISTS media_assets_url_idx;
CREATE INDEX IF NOT EXISTS media_assets_url_meta_idx ON media_assets (url, blurhash, width, height);
CREATE INDEX IF NOT EXISTS media_variants_key_idx ON media_variants (key);
CREATE INDEX IF NOT EXISTS media_assets_missing_blurhash_idx ON media_assets (id, mime_type, uploader_id) WHERE blurhash = '';
CREATE VIEW IF NOT EXISTS v_media_url_metadata AS
SELECT
  a.url AS asset_url,
  a.blurhash,
  a.width AS asset_width,
  a.height AS asset_height,
  v.id AS variant_id,
  v.asset_id,
  v.preset,
  v.width AS variant_width,
  v.height AS variant_height,
  v.key AS variant_key,
  v.url AS variant_url,
  v.mime_type AS variant_mime_type,
  v.size_bytes AS variant_size_bytes,
  v.created_at AS variant_created_at
FROM media_assets a
LEFT JOIN media_variants v ON v.asset_id = a.id;`,
  },
];

export default MEDIA_MIGRATIONS;
