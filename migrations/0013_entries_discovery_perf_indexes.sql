-- Normalize pinned_at invariant for partial/covering order indexes
UPDATE entries
SET pinned_at = COALESCE(updated_at, published_at, created_at)
WHERE pinned = 1 AND pinned_at IS NULL;

UPDATE entries
SET pinned_at = NULL
WHERE pinned = 0 AND pinned_at IS NOT NULL;

-- Drop stale, redundant, or superseded indexes
DROP INDEX IF EXISTS entry_translations_render_state_idx;
DROP INDEX IF EXISTS entry_translations_locale_idx;
DROP INDEX IF EXISTS entries_feed_idx;
DROP INDEX IF EXISTS entries_feed_pinned_at_idx;
DROP INDEX IF EXISTS entry_translations_entry_order_idx;

-- Public feed covering partial index (eliminates temp B-tree sorts on Home / Archive / Sitemap)
CREATE INDEX IF NOT EXISTS entries_public_feed_idx
  ON entries (type, pinned DESC, pinned_at DESC, published_at DESC, id DESC)
  WHERE status = 'published' AND listed = 1;

-- Admin list ordering indexes (unfiltered and type+status filtered)
CREATE INDEX IF NOT EXISTS entries_admin_order_idx
  ON entries (pinned DESC, pinned_at DESC, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS entries_admin_type_status_order_idx
  ON entries (type, status, pinned DESC, pinned_at DESC, updated_at DESC, id DESC);

-- Covering index for ordered translation locale lookups (sitemap / feed / detail)
CREATE INDEX IF NOT EXISTS entry_translations_entry_order_idx
  ON entry_translations (entry_id, sort_order, id, locale);

-- Public listed entries view matching partial index predicate
CREATE VIEW IF NOT EXISTS v_public_listed_entries AS
SELECT e.*
FROM entries e
WHERE e.status = 'published'
  AND e.listed = 1
  AND (e.published_at IS NULL OR e.published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- Rebuild FTS5 index aligned to rowid = entry_translations.id
DELETE FROM entries_fts;
INSERT INTO entries_fts (rowid, entry_id, locale, title, summary, plain_text)
SELECT t.id, t.entry_id, t.locale, t.title, t.summary, t.plain_text
FROM entry_translations t
INNER JOIN entries e ON e.id = t.entry_id
WHERE e.status = 'published';
