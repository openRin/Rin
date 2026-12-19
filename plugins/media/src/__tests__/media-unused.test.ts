import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { findUnusedMediaAssetIds } from "../lib/media-unused.ts";

function setupDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
    "../../../../migrations/0002_entry_translation_order.sql",
    "../../../../migrations/0005_media_variants.sql",
    "../../../../migrations/0008_perf_indexes.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }

  const baseD1 = createSqliteD1Mock(sqlite);
  const sqlLog: string[] = [];
  const d1 = {
    prepare(sql: string) {
      sqlLog.push(sql);
      return baseD1.prepare(sql);
    },
    batch(stmts: D1PreparedStatement[]) {
      return baseD1.batch(stmts);
    },
  } as unknown as D1Database;

  const now = "2026-12-19T00:00:00.000Z";
  sqlite
    .prepare(
      "INSERT INTO users (id, username, password_hash, display_name, role, avatar_url, created_at) VALUES (?, ?, 'hash', ?, 'user', ?, ?)",
    )
    .run(1, "alice", "Alice", "/blob/uploads/user-avatar.webp", now);
  sqlite
    .prepare(
      "INSERT INTO users (id, username, password_hash, display_name, role, avatar_url, created_at) VALUES (?, ?, 'hash', ?, 'user', '', ?)",
    )
    .run(2, "bob", "Bob", now);

  const insertAsset = sqlite.prepare(
    "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (?, ?, ?, 'image/webp', 100, 'r2', ?, ?)",
  );
  insertAsset.run(1, "uploads/user-avatar.webp", "/blob/uploads/user-avatar.webp", 1, now);
  insertAsset.run(2, "uploads/site-favicon.webp", "/blob/uploads/site-favicon.webp", 1, now);
  insertAsset.run(3, "uploads/friend-avatar.webp", "/blob/uploads/friend-avatar.webp", 1, now);
  insertAsset.run(4, "uploads/entry-img.webp", "/blob/uploads/entry-img.webp", 1, now);
  insertAsset.run(5, "uploads/unused-u1.webp", "/blob/uploads/unused-u1.webp", 1, now);
  insertAsset.run(6, "uploads/unused-u2.webp", "/blob/uploads/unused-u2.webp", 2, now);
  insertAsset.run(7, "uploads/stale-ref.webp", "/blob/uploads/stale-ref.webp", 2, now);

  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('site.favicon', ?, 1, ?)",
    )
    .run(JSON.stringify("/blob/uploads/site-favicon.webp"), now);
  sqlite
    .prepare(
      "INSERT INTO friends (id, name, site_url, avatar_url, status, created_at) VALUES (1, 'Friend', 'https://example.com', '/blob/uploads/friend-avatar.webp', 'approved', ?)",
    )
    .run(now);

  const insertRef = sqlite.prepare(
    "INSERT INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, ?, ?, ?)",
  );
  insertRef.run("uploads/entry-img.webp", "entry", 1, "Entry 1");
  // Non-indexed ref_kind must NOT protect replaced branding/avatar assets
  insertRef.run("uploads/stale-ref.webp", "site_avatar", 0, "site.avatar");

  return { sqlite, d1, sqlLog, now };
}

describe("findUnusedMediaAssetIds", () => {
  test("falls back when media.refs_indexed is not enabled", async () => {
    const { d1 } = setupDb();
    const res = await findUnusedMediaAssetIds(d1);
    expect(res).toEqual({ unusedIds: [], usedFastPath: false });
  });

  test("indexed fast path skips media_variants & COUNT(*), respects live refs, media_references, uploaderId, and multi-chunk keyset scan", async () => {
    const { sqlite, d1, sqlLog, now } = setupDb();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, ?)",
      )
      .run(now);

    const all = await findUnusedMediaAssetIds(d1, { chunkSize: 2 });
    expect(all.usedFastPath).toBe(true);
    expect(all.unusedIds).toEqual([5, 6, 7]);
    expect(sqlLog.some((s) => s.includes("media_variants"))).toBe(false);
    expect(sqlLog.some((s) => /COUNT\(\*\)/i.test(s))).toBe(false);

    const scoped = await findUnusedMediaAssetIds(d1, { uploaderId: 2, chunkSize: 2 });
    expect(scoped.usedFastPath).toBe(true);
    expect(scoped.unusedIds).toEqual([6, 7]);

    const capped = await findUnusedMediaAssetIds(d1, { maxUnused: 2, chunkSize: 2 });
    expect(capped.usedFastPath).toBe(true);
    expect(capped.unusedIds).toEqual([5, 6]);
  });

  test("falls back cleanly when media_references table is missing", async () => {
    const { sqlite, d1, now } = setupDb();
    sqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, ?)",
      )
      .run(now);
    sqlite.exec("DROP TABLE media_references;");

    const res = await findUnusedMediaAssetIds(d1);
    expect(res).toEqual({ unusedIds: [], usedFastPath: false });
  });
});
