-- Media, analytics, and user avatar lookup performance indexes.
-- Note: blurhash-dependent media_assets indexes and v_media_url_metadata are
-- defined in plugins/media/src/migrations.ts (after 0002_media_blurhash.sql)
-- so root migrations remain safe on DBs before plugin migrations run.

DROP INDEX IF EXISTS media_variants_asset_idx;
CREATE INDEX IF NOT EXISTS media_variants_key_idx ON media_variants (key);
CREATE INDEX IF NOT EXISTS entry_stats_pv_idx ON entry_stats (pv DESC);
CREATE INDEX IF NOT EXISTS users_avatar_url_idx
  ON users (avatar_url, id, username, display_name)
  WHERE avatar_url IS NOT NULL AND avatar_url != '';
