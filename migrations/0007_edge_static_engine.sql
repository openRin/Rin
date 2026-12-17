-- v3 Edge Static Engine tables + ownership registration for demoted foundation plugins
CREATE TABLE IF NOT EXISTS static_pages (
  path         TEXT PRIMARY KEY,
  plugin_id    TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'text/html; charset=utf-8',
  etag         TEXT NOT NULL,
  tags_hash    TEXT NOT NULL,
  render_epoch INTEGER NOT NULL,
  r2_key       TEXT,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_static_pages_plugin ON static_pages(plugin_id);

CREATE TABLE IF NOT EXISTS static_tag_index (
  tag       TEXT NOT NULL,
  path      TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  PRIMARY KEY (tag, path)
);
CREATE INDEX IF NOT EXISTS idx_static_tag_path   ON static_tag_index(path);
CREATE INDEX IF NOT EXISTS idx_static_tag_plugin ON static_tag_index(plugin_id);

CREATE TABLE IF NOT EXISTS static_revalidation_queue (
  path         TEXT PRIMARY KEY,
  plugin_id    TEXT NOT NULL,
  reason_tag   TEXT NOT NULL,
  target_epoch INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  attempts     INTEGER NOT NULL DEFAULT 0,
  lease_until  INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reval_pending ON static_revalidation_queue(status, lease_until);

-- Seed ownership for demoted foundation plugins (auth, entries, media)
INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'auth', name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'oauth_accounts', 'sessions', 'api_tokens');
INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'entries', name FROM sqlite_master WHERE type = 'table' AND name IN ('entries', 'entry_translations');
INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'media', name FROM sqlite_master WHERE type = 'table' AND name IN ('media_assets', 'media_variants');
