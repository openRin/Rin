/// <reference types="bun" />
import type { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ANALYTICS_MIGRATIONS } from "../../plugins/analytics/src/migrations.ts";
import { ANALYTICS_INSIGHTS_MIGRATIONS } from "../../plugins/analytics-insights/src/migrations.ts";
import { CATEGORIES_MIGRATIONS } from "../../plugins/categories/src/migrations.ts";
import { COMMENTS_MIGRATIONS } from "../../plugins/comments/src/migrations.ts";
import { ENTRIES_MIGRATIONS } from "../../plugins/entries/src/migrations.ts";
import { FRIENDS_MIGRATIONS } from "../../plugins/friends/src/migrations.ts";
import { MEDIA_MIGRATIONS } from "../../plugins/media/src/migrations.ts";
import { MOMENTS_MIGRATIONS } from "../../plugins/moments/src/migrations.ts";
import { REVISIONS_MIGRATIONS } from "../../plugins/revisions/src/migrations/index.ts";
import { SEARCH_MIGRATIONS } from "../../plugins/search/src/migrations.ts";
import { TAGS_MIGRATIONS } from "../../plugins/tags/src/migrations.ts";

const MIGRATIONS_DIR = resolve(import.meta.dir, "../../migrations");

function execIdempotentSql(db: Database, sql: string, label: string): void {
  const statements = sql
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    try {
      db.exec(stmt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/duplicate column name/i.test(msg)) continue;
      throw new Error(`Migration failed in ${label}: ${msg}\nSQL: ${stmt}`);
    }
  }
}

/**
 * Applies all root migrations (0000..0015+) and plugin migrations cleanly.
 * FTS5 rowid alignment (`0002_fts_rowid_align.sql`) is run separately after bulk seeding.
 */
export function applyAllMigrations(db: Database): void {
  const rootFiles = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of rootFiles) {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, file), "utf8");
    db.exec(sql);
  }

  const pluginSets = [
    { plugin: "entries", migrations: ENTRIES_MIGRATIONS },
    { plugin: "categories", migrations: CATEGORIES_MIGRATIONS },
    { plugin: "tags", migrations: TAGS_MIGRATIONS },
    { plugin: "revisions", migrations: REVISIONS_MIGRATIONS },
    { plugin: "comments", migrations: COMMENTS_MIGRATIONS },
    { plugin: "friends", migrations: FRIENDS_MIGRATIONS },
    { plugin: "moments", migrations: MOMENTS_MIGRATIONS },
    { plugin: "media", migrations: MEDIA_MIGRATIONS },
    { plugin: "analytics", migrations: ANALYTICS_MIGRATIONS },
    { plugin: "analytics-insights", migrations: ANALYTICS_INSIGHTS_MIGRATIONS },
    {
      plugin: "search",
      migrations: SEARCH_MIGRATIONS.filter((m) => m.name !== "0002_fts_rowid_align.sql"),
    },
  ];

  for (const set of pluginSets) {
    for (const mig of set.migrations) {
      execIdempotentSql(db, mig.sql, `${set.plugin}/${mig.name}`);
    }
  }
}

export function alignFtsIndex(db: Database): void {
  const alignMig = SEARCH_MIGRATIONS.find((m) => m.name === "0002_fts_rowid_align.sql");
  if (!alignMig) {
    throw new Error("Missing search/0002_fts_rowid_align.sql migration");
  }
  db.exec(alignMig.sql);
}

export function verifySchemaObjects(db: Database): string[] {
  const rows = db
    .prepare("SELECT type, name FROM sqlite_master WHERE type IN ('index', 'view')")
    .all() as Array<{ type: string; name: string }>;
  const indexes = new Set(rows.filter((r) => r.type === "index").map((r) => r.name));
  const views = new Set(rows.filter((r) => r.type === "view").map((r) => r.name));

  const requiredIndexes = [
    "entries_public_feed_idx",
    "entries_admin_order_idx",
    "entries_admin_type_status_order_idx",
    "entry_translations_entry_order_idx",
    "entries_category_public_feed_idx",
    "entries_category_lookup_idx",
    "idx_entry_revisions_entry_created",
    "comments_status_created_idx",
    "comments_created_at_idx",
    "comments_entry_created_idx",
    "comments_entry_status_idx",
    "comments_parent_id_idx",
    "comments_user_id_idx",
    "friends_status_display_order_idx",
    "friends_rank_key_nonempty_idx",
    "friends_status_health_idx",
    "friends_avatar_url_idx",
    "friends_user_id_idx",
    "moments_author_id_idx",
    "media_assets_url_meta_idx",
    "media_variants_key_idx",
    "media_assets_missing_blurhash_idx",
    "users_avatar_url_idx",
    "entry_stats_pv_idx",
    "entry_tags_tag_idx",
  ];
  const requiredViews = [
    "v_public_listed_entries",
    "v_comment_entry_summaries",
    "v_media_url_metadata",
  ];

  const missing: string[] = [];
  for (const name of requiredIndexes) {
    if (!indexes.has(name)) missing.push(`index:${name}`);
  }
  for (const name of requiredViews) {
    if (!views.has(name)) missing.push(`view:${name}`);
  }
  return missing;
}
