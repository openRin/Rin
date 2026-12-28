import { describe, expect, test } from "bun:test";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { deleteMediaAssetsChunk } from "../lib/media-batch-delete.ts";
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

  test("GET /unexpected excludes internal analytics spool NDJSON objects", async () => {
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
      async delete() {},
      async head() {
        return null;
      },
      async list() {
        return {
          objects: [
            { key: "_rin_analytics_spool/2026-12-28.ndjson", size: 512, uploaded: new Date() },
            { key: "uploads/orphan.png", size: 123, uploaded: new Date() },
          ],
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
    const body = (await res.json()) as { items: Array<{ key: string }>; total: number };
    const keys = body.items.map((item) => item.key);
    expect(keys).toContain("uploads/orphan.png");
    expect(keys.some((key) => key.startsWith("_rin_analytics_spool/"))).toBe(false);
    expect(body.total).toBe(1);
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
});
