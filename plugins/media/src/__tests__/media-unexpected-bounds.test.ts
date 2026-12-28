import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { deleteMediaAssetsChunk } from "../lib/media-batch-delete.ts";
import { registerMediaAssetRoutes } from "../server/routes-assets.ts";
import { registerMediaUnexpectedRoutes } from "../server/routes-unexpected.ts";

describe("media unexpected bounds & batch-delete error narrowing", () => {
  test("GET /unexpected queries media_assets/media_variants with IN clause instead of full table scan", async () => {
    const executedSql: string[] = [];
    const mockDb = {
      prepare(sql: string) {
        executedSql.push(sql);
        return {
          _sql: sql,
          bind() {
            return this;
          },
          async first() {
            return null;
          },
          async all() {
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ _sql: string }>) {
        return stmts.map(() => ({ results: [] }));
      },
    } as unknown as D1Database;

    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.use("*", async (c, next) => {
      c.set("db" as never, mockDb as never);
      c.set("rawDb" as never, mockDb as never);
      c.set("user" as never, { id: 1, role: "admin", status: "active" } as never);
      await next();
    });
    registerMediaUnexpectedRoutes(app);

    const bucket = {
      async get() {
        return null;
      },
      async put() {
        return null;
      },
      async delete() {},
      async head() {
        return null;
      },
      async list() {
        return {
          objects: [{ key: "uploads/orphan.png", size: 123, uploaded: new Date() }],
          truncated: false,
        };
      },
    } as unknown as R2Bucket;

    const res = await app.fetch(
      new Request("https://rin.example/unexpected"),
      { DB: mockDb, MEDIA_BUCKET: bucket } as never,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect(res.status).toBe(200);
    expect(executedSql.some((q) => q === "SELECT key FROM media_assets")).toBe(false);
    expect(executedSql.some((q) => q === "SELECT key FROM media_variants")).toBe(false);
    expect(executedSql.some((q) => q.includes("FROM media_assets WHERE key IN ("))).toBe(true);
    expect(executedSql.some((q) => q.includes("FROM media_variants WHERE key IN ("))).toBe(true);
  });

  test("deleteMediaAssetsChunk rethrows non-missing-table DB errors instead of swallowing them", async () => {
    const mockDb = {
      prepare: (sql: string) => ({
        _sql: sql,
        bind() {
          return this;
        },
        async all() {
          return { results: [] };
        },
      }),
      batch: async (stmts: Array<{ _sql: string }>) => {
        if (stmts.some((s) => s._sql.includes("FROM media_variants"))) {
          throw new Error("D1_ERROR: SQLITE_BUSY");
        }
        return stmts.map((s) =>
          s._sql.includes("FROM media_assets")
            ? {
                results: [
                  {
                    id: 1,
                    key: "uploads/a.png",
                    url: "/blob/uploads/a.png",
                    size_bytes: 100,
                    storage_backend: "r2",
                  },
                ],
              }
            : { results: [] },
        );
      },
    } as unknown as D1Database;

    await expect(deleteMediaAssetsChunk(mockDb, {} as never, [1])).rejects.toThrow(/SQLITE_BUSY/);
  });

  test("GET /unexpected excludes internal _rin_* objects (e.g. analytics .ndjson spool) and scans up to 5000 objects", async () => {
    const mockDb = {
      prepare(sql: string) {
        return {
          _sql: sql,
          bind() {
            return this;
          },
          async first() {
            return null;
          },
          async all() {
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ _sql: string }>) {
        return stmts.map(() => ({ results: [] }));
      },
    } as unknown as D1Database;

    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.use("*", async (c, next) => {
      c.set("db" as never, mockDb as never);
      c.set("rawDb" as never, mockDb as never);
      c.set("user" as never, { id: 1, role: "admin", status: "active" } as never);
      await next();
    });
    registerMediaUnexpectedRoutes(app);

    const listLimits: number[] = [];
    const allObjects = [
      {
        key: "_rin_analytics_spool/1700000001_ab12cd34.ndjson",
        size: 512,
        uploaded: new Date("2026-12-28T00:00:00.000Z"),
      },
      {
        key: "_rin_analytics_recent.json",
        size: 128,
        uploaded: new Date("2026-12-28T00:00:00.000Z"),
      },
      {
        key: "_rin_mirror_manifest.json",
        size: 256,
        uploaded: new Date("2026-12-28T00:00:00.000Z"),
      },
      ...Array.from({ length: 1050 }, (_, idx) => ({
        key: `uploads/2026/12/orphan-${String(idx).padStart(4, "0")}.png`,
        size: 100,
        uploaded: new Date("2026-12-28T00:00:00.000Z"),
      })),
    ];

    const bucket = {
      async get() {
        return null;
      },
      async put() {
        return null;
      },
      async delete() {},
      async head() {
        return null;
      },
      async list(opts?: { cursor?: string; limit?: number }) {
        const limit = opts?.limit ?? 500;
        listLimits.push(limit);
        const start = opts?.cursor ? Number.parseInt(opts.cursor, 10) : 0;
        const slice = allObjects.slice(start, start + limit);
        const nextIdx = start + slice.length;
        return {
          objects: slice,
          truncated: nextIdx < allObjects.length,
          ...(nextIdx < allObjects.length ? { cursor: String(nextIdx) } : {}),
        };
      },
    } as unknown as R2Bucket;

    const res = await app.fetch(
      new Request("https://rin.example/unexpected"),
      { DB: mockDb, MEDIA_BUCKET: bucket } as never,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<{ key: string }>;
      total: number;
      truncated: boolean;
    };
    expect(body.truncated).toBe(false);
    expect(body.total).toBe(1050);
    expect(body.items.some((item) => item.key.startsWith("_rin_"))).toBe(false);
    expect(body.items[0]?.key).toBe("uploads/2026/12/orphan-0000.png");
    expect(body.items[1049]?.key).toBe("uploads/2026/12/orphan-1049.png");
    expect(listLimits.length).toBeGreaterThanOrEqual(3);
  });

  test("POST /unexpected/delete protects internal _rin_* keys from deletion", async () => {
    const deletedBatches: string[][] = [];
    const mockDb = {
      prepare(sql: string) {
        return {
          _sql: sql,
          bind() {
            return this;
          },
          async first() {
            return null;
          },
          async all() {
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ _sql: string }>) {
        return stmts.map(() => ({ results: [] }));
      },
    } as unknown as D1Database;

    const app = new Router<ServerEnv>();
    app.onError(handleAppError);
    app.use("*", async (c, next) => {
      c.set("db" as never, mockDb as never);
      c.set("rawDb" as never, mockDb as never);
      c.set("user" as never, { id: 1, role: "admin", status: "active" } as never);
      await next();
    });
    registerMediaUnexpectedRoutes(app);

    const bucket = {
      async get() {
        return null;
      },
      async put() {
        return null;
      },
      async head() {
        return null;
      },
      async list() {
        return { objects: [], truncated: false };
      },
      async delete(keys: string | string[]) {
        deletedBatches.push(Array.isArray(keys) ? keys : [keys]);
      },
    } as unknown as R2Bucket;

    const res = await app.fetch(
      new Request("https://rin.example/unexpected/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          keys: ["_rin_analytics_spool/1700000001_ab12cd34.ndjson", "uploads/2026/12/orphan.png"],
        }),
      }),
      { DB: mockDb, MEDIA_BUCKET: bucket } as never,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      deletedCount: number;
      deletedKeys: string[];
      skippedIndexedKeys: string[];
    };
    expect(body.deletedCount).toBe(1);
    expect(body.deletedKeys).toEqual(["uploads/2026/12/orphan.png"]);
    expect(body.skippedIndexedKeys).toEqual(["_rin_analytics_spool/1700000001_ab12cd34.ndjson"]);
    expect(deletedBatches).toEqual([["uploads/2026/12/orphan.png"]]);
  });

  test("GET / accepts limit=200 pagination so assets beyond newest 200 remain reachable", async () => {
    const sqlite = new Database(":memory:");
    try {
      for (const file of [
        "../../../../migrations/0000_init.sql",
        "../../../../migrations/0001_moment_translations.sql",
        "../../../../migrations/0002_entry_translation_order.sql",
        "../../../../migrations/0005_media_variants.sql",
      ]) {
        sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
      }
      sqlite
        .prepare(
          "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, '2026-12-28T00:00:00.000Z')",
        )
        .run();
      const insertAsset = sqlite.prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (?, ?, ?, 'image/png', 100, 'r2', 1, '2026-12-28T00:00:00.000Z')",
      );
      for (let i = 1; i <= 250; i += 1) {
        insertAsset.run(i, `uploads/img-${i}.png`, `/blob/uploads/img-${i}.png`);
      }

      const d1 = createSqliteD1Mock(sqlite);
      const app = new Router<ServerEnv>();
      app.onError(handleAppError);
      app.use("*", async (c, next) => {
        c.set("db" as never, d1 as never);
        c.set("rawDb" as never, d1 as never);
        c.set("user" as never, { id: 1, role: "admin", status: "active" } as never);
        await next();
      });
      registerMediaAssetRoutes(app);

      const page1 = await app.fetch(
        new Request("https://rin.example/"),
        { DB: d1 } as never,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
      );
      expect(page1.status).toBe(200);
      const data1 = (await page1.json()) as { items: Array<{ id: number }>; total: number };
      expect(data1.total).toBe(250);
      expect(data1.items).toHaveLength(200);
      expect(data1.items[0]?.id).toBe(250);

      const page2 = await app.fetch(
        new Request("https://rin.example/?limit=200&offset=200"),
        { DB: d1 } as never,
        { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
      );
      expect(page2.status).toBe(200);
      const data2 = (await page2.json()) as { items: Array<{ id: number }>; total: number };
      expect(data2.total).toBe(250);
      expect(data2.items).toHaveLength(50);
      expect(data2.items[0]?.id).toBe(50);
      expect(data2.items[49]?.id).toBe(1);
    } finally {
      sqlite.close();
    }
  });
});
