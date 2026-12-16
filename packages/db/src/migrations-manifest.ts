export interface BundledMigration {
  readonly name: string;
  readonly sql: string;
}

export const BUNDLED_MIGRATIONS: readonly BundledMigration[] = [
  {
    name: "0000_init.sql",
    sql: `-- Initial D1 / SQLite schema (including FTS5 full-text search table)

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,
  avatar_url TEXT,
  password_hash TEXT,
  role TEXT DEFAULT 'member' NOT NULL,
  status TEXT DEFAULT 'active' NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON users (username);
CREATE INDEX IF NOT EXISTS users_role_status_idx ON users (role, status);

CREATE TABLE IF NOT EXISTS oauth_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  access_token_enc TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS oauth_provider_uid_unique ON oauth_accounts (provider, provider_user_id);
CREATE INDEX IF NOT EXISTS oauth_user_id_idx ON oauth_accounts (user_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  refresh_token_hash TEXT,
  mode TEXT DEFAULT 'cookie' NOT NULL,
  user_agent TEXT DEFAULT '' NOT NULL,
  ip_address TEXT DEFAULT '' NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS sessions_token_hash_unique ON sessions (token_hash);
CREATE INDEX IF NOT EXISTS sessions_refresh_hash_idx ON sessions (refresh_token_hash);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);

CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  prefix TEXT NOT NULL,
  scopes_json TEXT DEFAULT '["*"]' NOT NULL,
  last_used_at TEXT,
  expires_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS api_tokens_hash_unique ON api_tokens (token_hash);
CREATE INDEX IF NOT EXISTS api_tokens_user_id_idx ON api_tokens (user_id);

CREATE TABLE IF NOT EXISTS entries (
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
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS entry_translations_entry_locale_unique ON entry_translations (entry_id, locale);
CREATE INDEX IF NOT EXISTS entry_translations_locale_idx ON entry_translations (locale);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tags_slug_unique ON tags (slug);

CREATE TABLE IF NOT EXISTS entry_tags (
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  PRIMARY KEY (entry_id, tag_id)
);
CREATE INDEX IF NOT EXISTS entry_tags_tag_idx ON entry_tags (tag_id, entry_id);

CREATE TABLE IF NOT EXISTS comments (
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

CREATE TABLE IF NOT EXISTS moments (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content_md TEXT NOT NULL,
  rendered_html TEXT NOT NULL,
  media_json TEXT DEFAULT '[]' NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS moments_created_at_idx ON moments (created_at);

CREATE TABLE IF NOT EXISTS friends (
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
CREATE INDEX IF NOT EXISTS friends_status_order_idx ON friends (status, sort_order, created_at);

CREATE TABLE IF NOT EXISTS entry_stats (
  entry_id INTEGER PRIMARY KEY NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  pv INTEGER DEFAULT 0 NOT NULL,
  hll_data TEXT DEFAULT '' NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);

CREATE TABLE IF NOT EXISTS media_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  key TEXT NOT NULL,
  url TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_backend TEXT NOT NULL,
  uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS media_assets_key_unique ON media_assets (key);
CREATE INDEX IF NOT EXISTS media_assets_uploader_idx ON media_assets (uploader_id);

CREATE TABLE IF NOT EXISTS site_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  is_public INTEGER DEFAULT 0 NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
  entry_id UNINDEXED,
  locale UNINDEXED,
  title,
  summary,
  plain_text,
  tokenize='unicode61'
);
`,
  },
  {
    name: "0001_moment_translations.sql",
    sql: `ALTER TABLE \`moments\` ADD COLUMN \`translations_json\` text DEFAULT '{}' NOT NULL;\n`,
  },
  {
    name: "0002_entry_translation_order.sql",
    sql: `ALTER TABLE entry_translations ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;\n`,
  },
  {
    name: "0003_analytics_timeseries.sql",
    sql: `CREATE TABLE IF NOT EXISTS analytics_buckets (
  tier INTEGER NOT NULL,
  dimension INTEGER NOT NULL,
  bucket_ts INTEGER NOT NULL,
  metric INTEGER NOT NULL,
  dim_key TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tier, dimension, bucket_ts, metric, dim_key)
);
`,
  },
  {
    name: "0004_default_show_untranslated.sql",
    sql: `UPDATE site_settings
SET value_json = json_set(value_json, '$.showUntranslatedInList', json('true'))
WHERE key = 'i18n.config'
  AND json_valid(value_json) = 1
  AND COALESCE(json_extract(value_json, '$.showUntranslatedInList'), 0) = 0;

UPDATE site_settings
SET value_json = CAST(COALESCE(CAST(value_json AS INTEGER), 1) + 1 AS TEXT)
WHERE key = 'cache.epoch';
`,
  },
  {
    name: "0005_media_variants.sql",
    sql: `-- Store optional source image dimensions and pre-generated responsive variants.
ALTER TABLE media_assets ADD COLUMN width INTEGER;
ALTER TABLE media_assets ADD COLUMN height INTEGER;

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
`,
  },
];
