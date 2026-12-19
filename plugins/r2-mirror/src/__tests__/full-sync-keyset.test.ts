import { describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import { MIRROR_FULL_ENTRIES_CHUNK_SIZE, prepareMirrorPlan } from "../mirror/plan.ts";
import type { PublishedEntryRow } from "../mirror/types.ts";

function makeEntries(count: number): PublishedEntryRow[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: (idx + 1) * 2, // sparse IDs to verify keyset cursor uses row.id, not offset
    slug: `post-${idx + 1}`,
    type: idx % 5 === 0 ? "page" : "post",
    listed: 1,
    published_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  }));
}

function createFullSyncEnv(rows: readonly PublishedEntryRow[]) {
  const settingsRows = [
    {
      key: "i18n.config",
      value_json: JSON.stringify({ defaultLocale: "en", enabledLocales: ["en"] }),
    },
    { key: "site.page_size", value_json: JSON.stringify(10) },
    { key: "modules.states", value_json: JSON.stringify({}) },
  ];

  const executed: Array<{ sql: string; args: unknown[]; batched: boolean }> = [];
  const queryEntries = (sql: string, args: unknown[]) => {
    if (sql.includes("id > ?")) {
      const lastId = Number(args[0]);
      const limit = Number(args[1]);
      return rows.filter((r) => r.id > lastId).slice(0, limit);
    }
    const limit = Number(args[0] ?? rows.length);
    return rows.slice(0, limit);
  };

  const mockDb = {
    prepare(sql: string) {
      let args: unknown[] = [];
      return {
        _sql: sql,
        _args: () => args,
        bind(...values: unknown[]) {
          args = values;
          return this;
        },
        async first() {
          return null;
        },
        async all() {
          executed.push({ sql, args, batched: false });
          if (sql.includes("FROM site_settings")) return { results: settingsRows };
          if (sql.includes("FROM entries")) return { results: queryEntries(sql, args) };
          return { results: [] };
        },
      };
    },
    async batch(stmts: Array<{ _sql: string; _args: () => unknown[] }>) {
      return stmts.map((stmt) => {
        const args = stmt._args();
        executed.push({ sql: stmt._sql, args, batched: true });
        if (stmt._sql.includes("FROM site_settings")) return { results: settingsRows };
        if (stmt._sql.includes("FROM entries")) return { results: queryEntries(stmt._sql, args) };
        return { results: [] };
      });
    },
  };

  const bucket = {
    async get() {
      return null;
    },
    async put() {},
    async delete() {},
  };

  return {
    env: { DB: mockDb, SITE_BUCKET: bucket } as unknown as RinEnv,
    executed,
  };
}

describe("r2-mirror keyset-chunked full-sync entries", () => {
  test("exports MIRROR_FULL_ENTRIES_CHUNK_SIZE as 2000", () => {
    expect(MIRROR_FULL_ENTRIES_CHUNK_SIZE).toBe(2000);
  });

  test("single-batch fast path when published entries < chunkSize pays 0 extra RTTs", async () => {
    const rows = makeEntries(3);
    const { env, executed } = createFullSyncEnv(rows);
    const plan = await prepareMirrorPlan(env, { scope: "full" }, undefined, {
      entriesChunkSize: 5,
    });

    expect(plan).not.toBeNull();
    const entryQueries = executed.filter((q) => q.sql.includes("FROM entries"));
    expect(entryQueries).toHaveLength(1);
    expect(entryQueries[0]!.batched).toBe(true);
    expect(entryQueries[0]!.sql).toContain("ORDER BY id ASC LIMIT ?");
    expect(Object.keys(plan!.entryKeys).sort()).toEqual(rows.map((r) => String(r.id)).sort());
  });

  test("multi-chunk keyset loop loads exact full set with zero duplicates or gaps", async () => {
    const rows = makeEntries(7);
    const { env, executed } = createFullSyncEnv(rows);
    const plan = await prepareMirrorPlan(env, { scope: "full" }, undefined, {
      entriesChunkSize: 3,
    });

    expect(plan).not.toBeNull();
    const entryQueries = executed.filter((q) => q.sql.includes("FROM entries"));
    // 3 rows (batched) -> 3 rows (id > 6) -> 1 row (id > 12)
    expect(entryQueries).toHaveLength(3);
    expect(entryQueries[0]!.batched).toBe(true);
    expect(entryQueries[1]!.batched).toBe(false);
    expect(entryQueries[1]!.sql).toContain("WHERE id > ?");
    expect(entryQueries[1]!.args).toEqual([6, 3]);
    expect(entryQueries[2]!.args).toEqual([12, 3]);

    expect(
      Object.keys(plan!.entryKeys)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual(rows.map((r) => r.id));
  });

  test("exact multiple of chunkSize terminates cleanly after trailing empty chunk", async () => {
    const rows = makeEntries(6);
    const { env, executed } = createFullSyncEnv(rows);
    const plan = await prepareMirrorPlan(env, { scope: "full" }, undefined, {
      entriesChunkSize: 3,
    });

    expect(plan).not.toBeNull();
    const entryQueries = executed.filter((q) => q.sql.includes("FROM entries"));
    // 3 rows -> 3 rows (id > 6) -> 0 rows (id > 12)
    expect(entryQueries).toHaveLength(3);
    expect(
      Object.keys(plan!.entryKeys)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual(rows.map((r) => r.id));
  });
});
