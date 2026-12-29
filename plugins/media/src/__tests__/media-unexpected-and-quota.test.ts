import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clearCache, peekCache, setCache } from "@openrin/admin-runtime";
import type { MediaAssetDTO } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { mediaApi } from "../admin/api.ts";
import { compressAssetWithImagesBinding } from "../lib/media-compress-images.ts";
import { registerMediaUnexpectedRoutes } from "../server/routes-unexpected.ts";

function makeMockApp(mockDb: D1Database) {
  const app = new Router<ServerEnv>();
  app.onError(handleAppError);
  app.use("*", async (c, next) => {
    c.set("db" as never, mockDb as never);
    c.set("rawDb" as never, mockDb as never);
    c.set("user" as never, { id: 1, role: "admin", status: "active" } as never);
    await next();
  });
  registerMediaUnexpectedRoutes(app);
  return app;
}

describe("media unexpected pagination, D1 batching, cache patch, and quota errors", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearCache();
  });

  test("GET /unexpected paginates past >5000 _rin_* objects, chunks D1 batches <= 50, and isolates missing media_variants", async () => {
    const batchSizes: number[] = [];
    let missingVariantsThrown = false;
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
        batchSizes.push(stmts.length);
        if (stmts.some((s) => s._sql.includes("FROM media_variants"))) {
          missingVariantsThrown = true;
          throw new Error("D1_ERROR: no such table: media_variants");
        }
        return stmts.map((s) =>
          s._sql.includes("FROM media_assets")
            ? { results: [{ key: "uploads/indexed-0000.png" }] }
            : { results: [] },
        );
      },
    } as unknown as D1Database;

    const allObjects = [
      ...Array.from({ length: 5200 }, (_, idx) => ({
        key: `_rin_analytics_spool/${String(idx).padStart(5, "0")}.ndjson`,
        size: 64,
        uploaded: new Date("2026-12-28T00:00:00.000Z"),
      })),
      {
        key: "uploads/indexed-0000.png",
        size: 100,
        uploaded: new Date("2026-12-28T00:00:00.000Z"),
      },
      ...Array.from({ length: 2100 }, (_, idx) => ({
        key: `uploads/orphan-${String(idx).padStart(4, "0")}.png`,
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

    const app = makeMockApp(mockDb);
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
    expect(body.total).toBe(2100);
    expect(body.items.some((item) => item.key.startsWith("_rin_"))).toBe(false);
    expect(body.items.some((item) => item.key === "uploads/indexed-0000.png")).toBe(false);
    expect(body.items[0]?.key).toBe("uploads/orphan-0000.png");
    expect(body.items[2099]?.key).toBe("uploads/orphan-2099.png");
    expect(missingVariantsThrown).toBe(true);
    expect(batchSizes.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...batchSizes)).toBeLessThanOrEqual(50);
  });

  test("uploadMediaVariants preserves total in media list cache patch", async () => {
    const cacheKey = "/api/v1/admin/media";
    const initialAsset: MediaAssetDTO = {
      id: 42,
      key: "uploads/42.png",
      url: "/blob/uploads/42.png",
      mimeType: "image/png",
      sizeBytes: 1024,
      width: 800,
      height: 600,
      blurhash: null,
      storageBackend: "r2",
      uploaderId: 1,
      createdAt: "2026-12-28T00:00:00.000Z",
      referenceCount: 0,
      references: [],
      categories: [],
      variants: [],
    };
    setCache(cacheKey, { items: [initialAsset], total: 123 });

    const newVariants = [
      {
        id: 7,
        assetId: 42,
        preset: "sm" as const,
        width: 320,
        height: 240,
        key: "uploads/42-sm.webp",
        url: "/blob/uploads/42-sm.webp",
        mimeType: "image/webp",
        sizeBytes: 256,
        createdAt: "2026-12-28T00:00:00.000Z",
      },
    ];
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, variants: newVariants }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    const variantFile = new File([new Uint8Array([1, 2, 3])], "sm.webp", {
      type: "image/webp",
    });
    await mediaApi.uploadMediaVariants(42, {
      width: 1024,
      height: 768,
      variants: [{ preset: "sm", width: 320, height: 240, file: variantFile }],
    });

    const cached = peekCache<{ items: MediaAssetDTO[]; total?: number }>(cacheKey);
    expect(cached?.total).toBe(123);
    expect(cached?.items[0]?.width).toBe(1024);
    expect(cached?.items[0]?.height).toBe(768);
    expect(cached?.items[0]?.variants).toEqual(newVariants);
  });

  test("compressAssetWithImagesBinding propagates D1 quota error without writing site_settings", async () => {
    const executedSql: string[] = [];
    const quotaError = new Error("D1_ERROR: daily row write limit exceeded on free tier");
    const mockDb = {
      prepare(sql: string) {
        executedSql.push(sql);
        return {
          _sql: sql,
          bind() {
            return this;
          },
          async run() {
            throw new Error(`Unexpected write: ${sql}`);
          },
        };
      },
      async batch() {
        throw quotaError;
      },
    } as unknown as D1Database;

    await expect(
      compressAssetWithImagesBinding({ DB: mockDb } as never, mockDb, 1, { jobId: "job-quota" }),
    ).rejects.toThrow("daily row write limit exceeded");

    expect(executedSql.some((sql) => sql.includes("UPDATE site_settings"))).toBe(false);
    expect(executedSql.some((sql) => sql.includes("INSERT INTO site_settings"))).toBe(false);
  });

  test("compressAssetWithImagesBinding preserves original error message on non-quota failure", async () => {
    const recordedErrors: string[] = [];
    const mockDb = {
      prepare(sql: string) {
        return {
          _sql: sql,
          _args: [] as unknown[],
          bind(...args: unknown[]) {
            this._args = args;
            return this;
          },
          async run() {
            if (sql.includes("UPDATE site_settings")) {
              recordedErrors.push(String(this._args.find((a) => String(a).includes("R2 boom"))));
            }
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ _sql: string }>) {
        return stmts.map((s) => {
          if (s._sql.includes("FROM media_assets")) {
            return {
              results: [
                {
                  id: 99,
                  key: "uploads/fail.png",
                  url: "/blob/uploads/fail.png",
                  mime_type: "image/png",
                  size_bytes: 100,
                  width: 1200,
                  height: 800,
                  storage_backend: "r2",
                },
              ],
            };
          }
          if (s._sql.includes("COUNT(*)")) {
            return { results: [{ cnt: 0 }] };
          }
          return { results: [] };
        });
      },
    } as unknown as D1Database;

    const bucket = {
      async get() {
        throw new Error("R2 boom: timeout");
      },
      async put() {
        return null;
      },
      async delete() {},
    } as unknown as R2Bucket;
    const images = {
      input() {
        throw new Error("unused");
      },
    } as unknown as ImagesBinding;

    const res = await compressAssetWithImagesBinding(
      { DB: mockDb, MEDIA_BUCKET: bucket, IMAGES: images } as never,
      mockDb,
      99,
      { jobId: "job-err" },
    );

    expect(res.ok).toBe(false);
    expect(res.error).toBe("R2 boom: timeout");
    expect(recordedErrors).toEqual(["R2 boom: timeout"]);
  });
});
