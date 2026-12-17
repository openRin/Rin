-- Performance indexes and media reference index table

CREATE INDEX IF NOT EXISTS entry_translations_render_state_idx
  ON entry_translations (render_mode, render_version, entry_id);

CREATE INDEX IF NOT EXISTS entry_translations_render_version_idx
  ON entry_translations (render_version, entry_id);

CREATE INDEX IF NOT EXISTS entry_translations_entry_order_idx
  ON entry_translations (entry_id, sort_order, id);

CREATE INDEX IF NOT EXISTS media_assets_url_idx
  ON media_assets (url);

CREATE INDEX IF NOT EXISTS comments_created_at_idx
  ON comments (created_at DESC);

CREATE TABLE IF NOT EXISTS media_references (
  media_key TEXT NOT NULL,
  ref_kind TEXT NOT NULL,
  ref_id INTEGER NOT NULL DEFAULT 0,
  ref_label TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (media_key, ref_kind, ref_id)
);
CREATE INDEX IF NOT EXISTS media_references_ref_idx ON media_references (ref_kind, ref_id);
