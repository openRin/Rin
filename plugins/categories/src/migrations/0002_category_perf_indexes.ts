import type { PluginMigration } from "@openrin/plugin-kernel/server";

export const CATEGORY_PERF_INDEXES_MIGRATION: PluginMigration = {
  name: "0002_category_perf_indexes.sql",
  ownedTables: ["categories"],
  sql: `DROP INDEX IF EXISTS entries_category_idx;
CREATE INDEX IF NOT EXISTS entries_category_public_feed_idx
  ON entries (type, category_id, pinned DESC, pinned_at DESC, published_at DESC, id DESC)
  WHERE category_id IS NOT NULL AND status = 'published' AND listed = 1;
CREATE INDEX IF NOT EXISTS entries_category_lookup_idx
  ON entries (category_id, type)
  WHERE category_id IS NOT NULL;`,
};
