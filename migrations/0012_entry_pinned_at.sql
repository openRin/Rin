ALTER TABLE entries ADD COLUMN pinned_at TEXT;

UPDATE entries
SET pinned_at = COALESCE(updated_at, published_at, created_at)
WHERE pinned = 1 AND pinned_at IS NULL;

CREATE INDEX IF NOT EXISTS entries_feed_pinned_at_idx
  ON entries (type, status, listed, pinned, pinned_at, published_at);
