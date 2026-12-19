import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { extractReferencedMediaKeys, prepareMediaRefSyncStatements } from "../lib/media-refs.ts";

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
  const paramCounts: number[] = [];
  const d1 = {
    prepare(sql: string) {
      sqlLog.push(sql);
      const stmt = baseD1.prepare(sql);
      return {
        bind(...values: unknown[]) {
          paramCounts.push(values.length);
          return stmt.bind(...values);
        },
        all: stmt.all.bind(stmt),
        first: stmt.first.bind(stmt),
        run: stmt.run.bind(stmt),
        raw: stmt.raw.bind(stmt),
      };
    },
    batch(stmts: D1PreparedStatement[]) {
      return baseD1.batch(stmts);
    },
  } as unknown as D1Database;

  const now = "2026-12-19T00:00:00.000Z";
  sqlite
    .prepare(
      "INSERT INTO users (id, username, password_hash, display_name, role, avatar_url, created_at) VALUES (1, 'alice', 'hash', 'Alice', 'admin', '', ?)",
    )
    .run(now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, created_at, updated_at) VALUES (42, 'rin-1-0', 'post', 'published', 1, ?, ?)",
    )
    .run(now, now);

  return { sqlite, d1, sqlLog, paramCounts };
}

function getRefs(sqlite: Database) {
  return sqlite
    .prepare(
      "SELECT media_key, ref_kind, ref_id, ref_label FROM media_references ORDER BY media_key ASC",
    )
    .all() as Array<{
    media_key: string;
    ref_kind: string;
    ref_id: number;
    ref_label: string;
  }>;
}

describe("prepareMediaRefSyncStatements (entrySlug json_each)", () => {
  test("inserts 25+ media keys via a single json_each statement with no UNION ALL", async () => {
    const { sqlite, d1, sqlLog, paramCounts } = setupDb();
    const imageUrls = Array.from(
      { length: 10 },
      (_, idx) => `https://blobs.asrv.fun/uploads/2026/12/shot-${idx + 1}.webp`,
    );
    const blobRefs = Array.from(
      { length: 4 },
      (_, idx) => `![Blob ${idx + 1}](/blob/uploads/2026/12/blob-${idx + 1}.webp)`,
    );
    const coverImage = "https://blobs.asrv.fun/uploads/2026/12/cover.webp";
    const markdown = [
      ...imageUrls.map((url, idx) => `![Shot ${idx + 1}](${url})`),
      ...blobRefs,
    ].join("\n\n");
    const expectedKeys = extractReferencedMediaKeys([coverImage, markdown]).sort();
    expect(expectedKeys.length).toBeGreaterThanOrEqual(25);

    const stmts = prepareMediaRefSyncStatements(d1, "entry", 0, "Rin 1.0", [coverImage, markdown], {
      skipDelete: true,
      entrySlug: "rin-1-0",
    });

    expect(stmts).toHaveLength(1);
    expect(sqlLog).toHaveLength(1);
    expect(sqlLog[0]).toContain("json_each(?)");
    expect(sqlLog[0]).not.toContain("UNION ALL");
    expect(paramCounts).toEqual([3]);

    await d1.batch(stmts);
    const rows = getRefs(sqlite);
    expect(rows.map((r) => r.media_key)).toEqual(expectedKeys);
    for (const row of rows) {
      expect(row.ref_kind).toBe("entry");
      expect(row.ref_id).toBe(42);
      expect(row.ref_label).toBe("Rin 1.0");
    }

    // Re-running with INSERT OR IGNORE is idempotent and produces no duplicates
    const rerunStmts = prepareMediaRefSyncStatements(
      d1,
      "entry",
      0,
      "Rin 1.0",
      [coverImage, markdown],
      {
        skipDelete: true,
        entrySlug: "rin-1-0",
      },
    );
    await d1.batch(rerunStmts);
    expect(getRefs(sqlite)).toEqual(rows);
  });

  test("chunks keys larger than 100 into multiple json_each statements", async () => {
    const { sqlite, d1, sqlLog, paramCounts } = setupDb();
    const imageUrls = Array.from(
      { length: 60 },
      (_, idx) => `https://blobs.asrv.fun/uploads/2026/12/bulk-${idx + 1}.webp`,
    );
    const markdown = imageUrls.map((url) => `![](${url})`).join("\n");
    const expectedKeys = extractReferencedMediaKeys([markdown]).sort();
    expect(expectedKeys.length).toBe(120);

    const stmts = prepareMediaRefSyncStatements(d1, "entry", 0, "Bulk", [markdown], {
      skipDelete: true,
      entrySlug: "rin-1-0",
    });

    expect(stmts).toHaveLength(2);
    expect(sqlLog.every((s) => s.includes("json_each(?)") && !s.includes("UNION ALL"))).toBe(true);
    expect(paramCounts).toEqual([3, 3]);

    await d1.batch(stmts);
    expect(getRefs(sqlite).map((r) => r.media_key)).toEqual(expectedKeys);
  });

  test("missing entrySlug safely inserts 0 rows without error", async () => {
    const { sqlite, d1, sqlLog } = setupDb();
    const urls = Array.from(
      { length: 9 },
      (_, idx) => `https://blobs.asrv.fun/uploads/2026/12/miss-${idx + 1}.webp`,
    );
    const markdown = urls.map((u) => `![](${u})`).join("\n");

    const stmts = prepareMediaRefSyncStatements(d1, "entry", 0, "Missing", [markdown], {
      skipDelete: true,
      entrySlug: "does-not-exist",
    });

    expect(stmts).toHaveLength(1);
    expect(sqlLog[0]).toContain("json_each(?)");
    await d1.batch(stmts);
    expect(getRefs(sqlite)).toEqual([]);
  });

  test("single-key insert works identically with direct SELECT", async () => {
    const { sqlite, d1, sqlLog, paramCounts } = setupDb();
    const singleKey = "avatar.webp";
    const expectedKeys = extractReferencedMediaKeys([`<img src="${singleKey}" />`]);
    expect(expectedKeys).toEqual([singleKey]);

    const stmts = prepareMediaRefSyncStatements(
      d1,
      "entry",
      0,
      "Single",
      [`<img src="${singleKey}" />`],
      {
        skipDelete: true,
        entrySlug: "rin-1-0",
      },
    );

    expect(stmts).toHaveLength(1);
    expect(sqlLog[0]).not.toContain("UNION ALL");
    expect(sqlLog[0]).not.toContain("json_each(?)");
    expect(paramCounts).toEqual([3]);

    await d1.batch(stmts);
    expect(getRefs(sqlite)).toEqual([
      {
        media_key: "avatar.webp",
        ref_kind: "entry",
        ref_id: 42,
        ref_label: "Single",
      },
    ]);
  });
});
