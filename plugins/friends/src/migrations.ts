import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const FRIENDS_MIGRATIONS: readonly PluginMigration[] = [
  {
    name: "0001_init_friends.sql",
    ownedTables: ["friends"],
    sql: `CREATE TABLE IF NOT EXISTS friends (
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
CREATE INDEX IF NOT EXISTS friends_status_order_idx ON friends (status, sort_order, created_at);`,
  },
  {
    name: "0002_friends_rank_key.sql",
    ownedTables: ["friends"],
    sql: `ALTER TABLE friends ADD COLUMN rank_key TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS friends_status_rank_idx ON friends (status, rank_key, sort_order, id);`,
  },
  {
    name: "0003_friends_perf_indexes.sql",
    ownedTables: ["friends"],
    sql: `DROP INDEX IF EXISTS friends_status_rank_idx;
DROP INDEX IF EXISTS friends_status_order_idx;
CREATE INDEX IF NOT EXISTS friends_status_display_order_idx ON friends (status, (rank_key = ''), rank_key, sort_order, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS friends_rank_key_nonempty_idx ON friends (rank_key DESC) WHERE rank_key != '';
CREATE INDEX IF NOT EXISTS friends_status_health_idx ON friends (status, last_checked_at ASC, site_url);
CREATE INDEX IF NOT EXISTS friends_avatar_url_idx ON friends (avatar_url, id, name) WHERE avatar_url != '';
CREATE INDEX IF NOT EXISTS friends_user_id_idx ON friends (user_id) WHERE user_id IS NOT NULL;`,
  },
];

export default FRIENDS_MIGRATIONS;
