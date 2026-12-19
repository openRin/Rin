-- Social & content plugins performance indexes and pre-aggregated views

-- Comments: ascending index matches ORDER BY created_at DESC via reverse scan and avoids temp B-tree on mixed plans
DROP INDEX IF EXISTS comments_created_at_idx;
CREATE INDEX IF NOT EXISTS comments_created_at_idx
  ON comments (created_at);

CREATE INDEX IF NOT EXISTS comments_status_created_idx
  ON comments (status, created_at);

CREATE INDEX IF NOT EXISTS comments_entry_created_idx
  ON comments (entry_id, created_at);

CREATE INDEX IF NOT EXISTS comments_parent_id_idx
  ON comments (parent_id)
  WHERE parent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS comments_user_id_idx
  ON comments (user_id)
  WHERE user_id IS NOT NULL;

DROP VIEW IF EXISTS v_comment_entry_summaries;
CREATE VIEW IF NOT EXISTS v_comment_entry_summaries AS
SELECT
  agg.entry_id,
  e.slug AS entry_slug,
  e.type AS entry_type,
  COALESCE(
    (
      SELECT t.title
      FROM entry_translations t
      WHERE t.entry_id = agg.entry_id
      ORDER BY t.sort_order ASC, t.id ASC
      LIMIT 1
    ),
    e.slug
  ) AS entry_title,
  agg.total_count,
  agg.pending_count,
  agg.approved_count,
  agg.rejected_count,
  agg.latest_comment_at
FROM (
  SELECT
    c.entry_id,
    COUNT(*) AS total_count,
    COUNT(*) FILTER (WHERE c.status = 'pending') AS pending_count,
    COUNT(*) FILTER (WHERE c.status = 'approved') AS approved_count,
    COUNT(*) FILTER (WHERE c.status = 'rejected') AS rejected_count,
    MAX(c.created_at) AS latest_comment_at
  FROM comments c
  GROUP BY c.entry_id
) agg
INNER JOIN entries e ON e.id = agg.entry_id;

-- Friends: replace redundant indexes with expression + covering + partial indexes
DROP INDEX IF EXISTS friends_status_rank_idx;
DROP INDEX IF EXISTS friends_status_order_idx;

CREATE INDEX IF NOT EXISTS friends_status_display_order_idx
  ON friends (status, (rank_key = ''), rank_key, sort_order, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS friends_rank_key_nonempty_idx
  ON friends (rank_key DESC)
  WHERE rank_key != '';

CREATE INDEX IF NOT EXISTS friends_status_health_idx
  ON friends (status, last_checked_at ASC, site_url);

CREATE INDEX IF NOT EXISTS friends_avatar_url_idx
  ON friends (avatar_url, id, name)
  WHERE avatar_url != '';

CREATE INDEX IF NOT EXISTS friends_user_id_idx
  ON friends (user_id)
  WHERE user_id IS NOT NULL;

-- Moments: FK index for author deletion/lookup cascades
CREATE INDEX IF NOT EXISTS moments_author_id_idx
  ON moments (author_id);
