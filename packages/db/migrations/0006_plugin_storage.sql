-- Plugin key-value store and table ownership registry
CREATE TABLE IF NOT EXISTS plugin_kv (
  plugin_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  PRIMARY KEY (plugin_id, key)
);

CREATE TABLE IF NOT EXISTS plugin_tables (
  plugin_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  PRIMARY KEY (plugin_id, table_name)
);

-- Seed ownership for existing built-in plugin tables if present
INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'tags', name FROM sqlite_master WHERE type = 'table' AND name IN ('tags', 'entry_tags');
INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'comments', name FROM sqlite_master WHERE type = 'table' AND name = 'comments';
INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'moments', name FROM sqlite_master WHERE type = 'table' AND name = 'moments';
INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'friends', name FROM sqlite_master WHERE type = 'table' AND name = 'friends';
INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'analytics', name FROM sqlite_master WHERE type = 'table' AND name = 'entry_stats';
INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'analytics-insights', name FROM sqlite_master WHERE type = 'table' AND name = 'analytics_buckets';
INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'search', name FROM sqlite_master WHERE type = 'table' AND name = 'entries_fts';
