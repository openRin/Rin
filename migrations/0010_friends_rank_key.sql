-- Add fractional-indexing rank_key column for O(1) custom friend link ordering.
ALTER TABLE friends ADD COLUMN rank_key TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS friends_status_rank_idx ON friends (status, rank_key, sort_order, id);
