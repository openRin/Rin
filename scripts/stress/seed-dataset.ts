/// <reference types="bun" />
import { Database } from "bun:sqlite";
import { seedCategoriesEntriesTagsRevisions, seedSystemAndUsers } from "./seed-data-content.ts";
import { seedCommentsFriendsMoments, seedMediaAndAnalytics } from "./seed-data-social-media.ts";
import { alignFtsIndex, applyAllMigrations, verifySchemaObjects } from "./seed-schema.ts";

export interface SeededStressDb {
  db: Database;
  nowSec: number;
  nowIso: string;
  seedMs: number;
  counts: Record<string, number>;
  missingSchemaObjects: string[];
}

function readScalar(db: Database, sql: string): number {
  const stmt = db.prepare(sql);
  try {
    const row = stmt.get() as { val: number | null } | null;
    return Number(row?.val ?? 0);
  } finally {
    stmt.finalize();
  }
}

export function createSeededStressDb(): SeededStressDb {
  const start = performance.now();
  const nowSec = Math.floor(Date.now() / 1000);
  const nowIso = new Date(nowSec * 1000).toISOString();

  const db = new Database(":memory:");
  db.exec(`
    PRAGMA synchronous = OFF;
    PRAGMA journal_mode = MEMORY;
    PRAGMA temp_store = MEMORY;
    PRAGMA foreign_keys = OFF;
  `);

  applyAllMigrations(db);

  db.exec("BEGIN TRANSACTION;");
  try {
    seedSystemAndUsers(db, nowSec);
    seedCategoriesEntriesTagsRevisions(db, nowSec);
    seedCommentsFriendsMoments(db, nowSec);
    seedMediaAndAnalytics(db, nowSec);
    alignFtsIndex(db);
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }

  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("ANALYZE;");

  const missingSchemaObjects = verifySchemaObjects(db);

  const counts: Record<string, number> = {
    entries: readScalar(db, "SELECT COUNT(*) AS val FROM entries"),
    entry_translations: readScalar(db, "SELECT COUNT(*) AS val FROM entry_translations"),
    entries_fts: readScalar(db, "SELECT COUNT(*) AS val FROM entries_fts"),
    comments: readScalar(db, "SELECT COUNT(*) AS val FROM comments"),
    pending_comments: readScalar(
      db,
      "SELECT COUNT(*) AS val FROM comments WHERE status = 'pending'",
    ),
    entry_stats: readScalar(db, "SELECT COUNT(*) AS val FROM entry_stats"),
    total_pv: readScalar(db, "SELECT COALESCE(SUM(pv), 0) AS val FROM entry_stats"),
    analytics_buckets: readScalar(db, "SELECT COUNT(*) AS val FROM analytics_buckets"),
    total_visits: readScalar(db, "SELECT COALESCE(SUM(count), 0) AS val FROM analytics_buckets"),
    friends: readScalar(db, "SELECT COUNT(*) AS val FROM friends"),
    tags: readScalar(db, "SELECT COUNT(*) AS val FROM tags"),
    entry_tags: readScalar(db, "SELECT COUNT(*) AS val FROM entry_tags"),
    categories: readScalar(db, "SELECT COUNT(*) AS val FROM categories"),
    media_assets: readScalar(db, "SELECT COUNT(*) AS val FROM media_assets"),
    missing_blurhash: readScalar(
      db,
      "SELECT COUNT(*) AS val FROM media_assets WHERE blurhash = ''",
    ),
    media_variants: readScalar(db, "SELECT COUNT(*) AS val FROM media_variants"),
    media_references: readScalar(db, "SELECT COUNT(*) AS val FROM media_references"),
    entry_revisions: readScalar(db, "SELECT COUNT(*) AS val FROM entry_revisions"),
    moments: readScalar(db, "SELECT COUNT(*) AS val FROM moments"),
    users: readScalar(db, "SELECT COUNT(*) AS val FROM users"),
    sessions: readScalar(db, "SELECT COUNT(*) AS val FROM sessions"),
    api_tokens: readScalar(db, "SELECT COUNT(*) AS val FROM api_tokens"),
    site_settings: readScalar(db, "SELECT COUNT(*) AS val FROM site_settings"),
    plugin_kv: readScalar(db, "SELECT COUNT(*) AS val FROM plugin_kv"),
  };

  return {
    db,
    nowSec,
    nowIso,
    seedMs: performance.now() - start,
    counts,
    missingSchemaObjects,
  };
}
