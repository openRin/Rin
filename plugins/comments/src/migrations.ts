import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const COMMENTS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_comments.sql",
    ownedTables: ["comments"],
    sql: `CREATE TABLE IF NOT EXISTS comments (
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
CREATE INDEX IF NOT EXISTS comments_created_at_idx ON comments (created_at);`,
  },
  {
    name: "0002_comments_perf_indexes.sql",
    ownedTables: ["comments"],
    sql: `DROP INDEX IF EXISTS comments_created_at_idx;
CREATE INDEX IF NOT EXISTS comments_created_at_idx ON comments (created_at);
CREATE INDEX IF NOT EXISTS comments_status_created_idx ON comments (status, created_at);
CREATE INDEX IF NOT EXISTS comments_entry_created_idx ON comments (entry_id, created_at);
CREATE INDEX IF NOT EXISTS comments_parent_id_idx ON comments (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS comments_user_id_idx ON comments (user_id) WHERE user_id IS NOT NULL;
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
INNER JOIN entries e ON e.id = agg.entry_id;`,
  },
  {
    name: "0003_comment_images.sql",
    ownedTables: ["comment_images"],
    sql: `CREATE TABLE IF NOT EXISTS comment_images (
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
CREATE INDEX IF NOT EXISTS comment_images_size_bytes_idx ON comment_images (size_bytes);`,
  },
];

export default COMMENTS_MIGRATIONS;
