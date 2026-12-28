CREATE TABLE IF NOT EXISTS comment_images (
  id TEXT PRIMARY KEY NOT NULL,
  comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  sort_order INTEGER DEFAULT 0 NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  width INTEGER DEFAULT 0 NOT NULL,
  height INTEGER DEFAULT 0 NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
);
CREATE INDEX IF NOT EXISTS comment_images_comment_order_idx ON comment_images (comment_id, sort_order, id);
CREATE INDEX IF NOT EXISTS comment_images_entry_id_idx ON comment_images (entry_id);
CREATE INDEX IF NOT EXISTS comment_images_size_bytes_idx ON comment_images (size_bytes);
