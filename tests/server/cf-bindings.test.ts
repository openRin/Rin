import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminSettingsResponse, HealthResponse } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { createApiApp } from "@openrin/server";
import { DEFAULT_WORKERS_AI_MODEL, resolveWorkersAiModel } from "@openrin/server/ai-provider";
import {
  detectCloudflareBindings,
  resolveAnalyticsEngine,
  resolveEmailBinding,
  resolveImagesBinding,
  resolveR2Bucket,
  resolveRateLimiter,
  resolveTaskQueue,
  resolveWorkersAi,
} from "@openrin/server/bindings";
import { hashPassword } from "@openrin/server/crypto";
import { createPublicMetaApp } from "@openrin/server/meta";
import { checkRateLimit, resetFallbackRateLimiter } from "@openrin/server/rate-limit";
import { handleQueue } from "@openrin/server/runtime";
import { enqueueTask } from "@openrin/server/task-queue";
import { generateAiSummaryForEntry } from "../../plugins/ai-summary/src/server/generate.ts";
import { translateWithAi } from "../../plugins/entries/src/ai/translate-text.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";
import { createMockTaskQueue, drainMockTaskQueue, TEST_BUILTIN_PLUGINS } from "./test-plugins.ts";

async function createTestApp(extraEnv: Partial<RinEnv> = {}) {
  resetFallbackRateLimiter();

  const sqlite = new Database(":memory:");
  sqlite.exec(readFileSync(resolve(import.meta.dir, "../../migrations/0000_init.sql"), "utf8"));
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0001_moment_translations.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../migrations/0003_analytics_timeseries.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../migrations/0004_default_show_untranslated.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../migrations/0005_media_variants.sql"), "utf8"),
  );

  const now = new Date().toISOString();
  const passwordHash = await hashPassword("admin123456");
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', ?, 'admin', 'active', ?, ?)",
    )
    .run(passwordHash, now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('site.initialized', 'true', 1, ?)",
    )
    .run(now);

  const d1 = createSqliteD1Mock(sqlite);
  const env: RinEnv = { DB: d1, JWT_SECRET: "test-secret", ...extraEnv };
  const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const metaApp = createPublicMetaApp();
  return { sqlite, d1, env, app, metaApp };
}

async function loginAsAdmin(app: ReturnType<typeof createApiApp>, env: RinEnv) {
  const res = await app.fetch(
    new Request("http://localhost/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "cookie" }),
    }),
    env,
  );
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie") ?? "";
  return cookie.split(";")[0] ?? "";
}

function createFakeR2(store = new Map<string, { body: Uint8Array; contentType: string }>()) {
  return {
    get: async (key: string) => {
      const hit = store.get(key);
      if (!hit) return null;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(hit.body);
            controller.close();
          },
        }),
        size: hit.body.byteLength,
        arrayBuffer: async () => hit.body.slice().buffer,
        httpEtag: '"mock-etag"',
        httpMetadata: { contentType: hit.contentType },
        writeHttpMetadata: (headers: Headers) => {
          headers.set("Content-Type", hit.contentType);
        },
      };
    },
    put: async (
      key: string,
      value: Uint8Array,
      opts?: { httpMetadata?: { contentType?: string } },
    ) => {
      store.set(key, {
        body: value,
        contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream",
      });
      return null;
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    head: async () => null,
    list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
    createMultipartUpload: async () => ({}),
  };
}

function createFakeKv() {
  return {
    get: async () => null,
    put: async () => {},
    delete: async () => {},
    list: async () => ({ keys: [], list_complete: true, cacheStatus: null }),
    getWithMetadata: async () => ({ value: null, metadata: null, cacheStatus: null }),
  };
}

function createFakeQueue(sent: unknown[] = []) {
  return {
    metrics: async () => ({ backlogCount: 0, backlogBytes: 0 }),
    send: async (msg: unknown) => {
      sent.push(msg);
      return { metadata: { metrics: { backlogCount: sent.length, backlogBytes: 0 } } };
    },
    sendBatch: async () => ({ metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } }),
  };
}

function createFakeImages(opts?: {
  shouldThrow?: boolean;
  outputMime?: string;
  outputBytes?: Uint8Array;
  outputCalls?: Array<{ format: string; quality?: number; anim?: boolean }>;
}) {
  return {
    info: async () => ({ format: "image/png", width: 800, height: 600, fileSize: 1024 }),
    input: () => {
      const transformer = {
        transform: () => transformer,
        draw: () => transformer,
        output: async (outOpts: { format?: string; quality?: number; anim?: boolean }) => {
          opts?.outputCalls?.push({
            format: outOpts.format ?? "",
            quality: outOpts.quality,
            anim: outOpts.anim,
          });
          if (opts?.shouldThrow) {
            throw new Error("images transform failed");
          }
          const mime = opts?.outputMime ?? outOpts.format ?? "image/webp";
          const bytes = opts?.outputBytes ?? new TextEncoder().encode(`transformed:${mime}`);
          return {
            contentType: () => mime,
            image: () =>
              new ReadableStream({
                start(controller) {
                  controller.enqueue(bytes);
                  controller.close();
                },
              }),
            response: () =>
              new Response(bytes as unknown as BodyInit, { headers: { "Content-Type": mime } }),
          };
        },
      };
      return transformer;
    },
    text: () => {
      throw new Error("not implemented");
    },
    hosted: {} as ImagesBinding["hosted"],
  };
}

function createFakeRateLimiter(allow: boolean | (() => boolean) = true, calls: string[] = []) {
  return {
    limit: async ({ key }: { key: string }) => {
      calls.push(key);
      const ok = typeof allow === "function" ? allow() : allow;
      return { success: ok };
    },
  };
}

function createFakeAi(responseText = "Mocked Workers AI output", calledModels?: string[]) {
  return {
    aiGatewayLogId: null,
    gateway: () => ({}) as ReturnType<Ai["gateway"]>,
    run: async (model: string, _input: unknown) => {
      calledModels?.push(model);
      return { response: responseText };
    },
  };
}

function createFakeAnalyticsEngine(points: unknown[] = []) {
  return {
    writeDataPoint: (event?: AnalyticsEngineDataPoint) => {
      points.push(event);
    },
  };
}

function createFakeEmailSender() {
  return {
    send: async () => ({ messageId: "mock-email-id" }),
  };
}

describe("Cloudflare bindings auto-detection and fallbacks", () => {
  beforeEach(() => {
    resetFallbackRateLimiter();
  });

  test("auto-detects preferred and arbitrary Dashboard binding names without cross-contamination", () => {
    const fakeR2 = createFakeR2();
    const fakeQueue = createFakeQueue();
    const fakeImages = createFakeImages();
    const fakeLimiter = createFakeRateLimiter();
    const fakeAi = createFakeAi();
    const fakeAe = createFakeAnalyticsEngine();
    const fakeEmail = createFakeEmailSender();
    const fakeMediaBindingOnly = { input: () => ({}) };
    const fakeFetcher = { fetch: async () => new Response("ok") };

    const emptyEnv = {
      DB: { prepare: () => ({}), batch: async () => [] } as unknown as D1Database,
      ASSETS: fakeFetcher as unknown as Fetcher,
      MEDIA_STREAM: fakeMediaBindingOnly,
    } as unknown as RinEnv;

    const emptyDetected = detectCloudflareBindings(emptyEnv);
    expect(emptyDetected.r2).toBeNull();
    expect(emptyDetected.queue).toBeNull();
    expect(emptyDetected.images).toBeNull();
    expect(emptyDetected.rateLimiter).toBeNull();
    expect(emptyDetected.ai).toBeNull();
    expect(emptyDetected.analyticsEngine).toBeNull();
    expect(emptyDetected.email).toBeNull();

    // Cross-binding isolation: KV-like binding must not be detected as R2, and minimal Queue must not match Email
    expect(
      resolveR2Bucket({ DB: emptyEnv.DB, CACHE_KV: createFakeKv() } as unknown as RinEnv),
    ).toBeNull();
    expect(
      resolveEmailBinding({
        DB: emptyEnv.DB,
        TASK_QUEUE: { send: async () => ({}) },
      } as unknown as RinEnv),
    ).toBeNull();

    const customEnv = {
      DB: emptyEnv.DB,
      ASSETS: emptyEnv.ASSETS,
      CUSTOM_BUCKET: fakeR2,
      MY_JOBS: fakeQueue,
      MY_IMAGES: fakeImages,
      MY_LIMITER: fakeLimiter,
      MY_WORKERS_AI: fakeAi,
      MY_AE_DATASET: fakeAe,
      MY_EMAIL_SENDER: fakeEmail,
    } as unknown as RinEnv;

    expect(resolveR2Bucket(customEnv)?.bindingName).toBe("CUSTOM_BUCKET");
    expect(resolveTaskQueue(customEnv)?.bindingName).toBe("MY_JOBS");
    expect(resolveImagesBinding(customEnv)?.bindingName).toBe("MY_IMAGES");
    expect(resolveRateLimiter(customEnv)?.bindingName).toBe("MY_LIMITER");
    expect(resolveWorkersAi(customEnv)?.bindingName).toBe("MY_WORKERS_AI");
    expect(resolveAnalyticsEngine(customEnv)?.bindingName).toBe("MY_AE_DATASET");
    expect(resolveEmailBinding(customEnv)?.bindingName).toBe("MY_EMAIL_SENDER");
  });

  test("caches binding detection per env reference in WeakMap without re-scanning", () => {
    let getterHits = 0;
    const fakeQueue = createFakeQueue();
    const envWithGetter = {
      DB: { prepare: () => ({}), batch: async () => [] } as unknown as D1Database,
    } as Record<string, unknown>;
    Object.defineProperty(envWithGetter, "UNUSUAL_QUEUE_NAME", {
      enumerable: true,
      get() {
        getterHits += 1;
        return fakeQueue;
      },
    });

    const typedEnv = envWithGetter as unknown as RinEnv;
    expect(resolveTaskQueue(typedEnv)?.bindingName).toBe("UNUSUAL_QUEUE_NAME");
    expect(getterHits).toBe(1);

    // Subsequent calls on the same env reference hit WeakMap cache
    expect(resolveTaskQueue(typedEnv)?.bindingName).toBe("UNUSUAL_QUEUE_NAME");
    expect(resolveR2Bucket(typedEnv)).toBeNull();
    expect(detectCloudflareBindings(typedEnv).queue?.bindingName).toBe("UNUSUAL_QUEUE_NAME");
    expect(getterHits).toBe(1);

    // A distinct env object triggers a fresh single-pass scan
    const otherEnv = {
      DB: { prepare: () => ({}), batch: async () => [] } as unknown as D1Database,
      ANOTHER_QUEUE: fakeQueue,
    } as unknown as RinEnv;
    expect(resolveTaskQueue(otherEnv)?.bindingName).toBe("ANOTHER_QUEUE");
  });

  test("/v1/health reports all binding booleans (including email), detected bindingNames, and declaredBindings", async () => {
    const { app, env } = await createTestApp({
      SITE_BUCKET: createFakeR2() as unknown as R2Bucket,
      CUSTOM_AE: createFakeAnalyticsEngine() as unknown as AnalyticsEngineDataset,
      CUSTOM_MAILER: createFakeEmailSender() as unknown as SendEmail,
    } as Partial<RinEnv>);

    const res = await app.fetch(new Request("http://localhost/v1/health"), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as HealthResponse;
    expect(body.bindings).toEqual({
      db: true,
      r2: false,
      siteMirror: true,
      queue: false,
      images: false,
      rateLimiter: false,
      ai: false,
      analyticsEngine: true,
      email: true,
    });
    expect(body.bindingNames?.siteMirror).toBe("SITE_BUCKET");
    expect(body.bindingNames?.analyticsEngine).toBe("CUSTOM_AE");
    expect(body.bindingNames?.email).toBe("CUSTOM_MAILER");
    expect(body.bindingNames?.r2).toBeNull();
    expect(body.declaredBindings).toBeUndefined();

    const declared = [
      "db",
      "r2",
      "queue",
      "images",
      "rateLimiter",
      "ai",
      "analyticsEngine",
    ] as const;
    const declaredApp = createApiApp({
      plugins: TEST_BUILTIN_PLUGINS,
      declaredBindings: declared,
    });
    const declaredRes = await declaredApp.fetch(new Request("http://localhost/v1/health"), env);
    expect(declaredRes.status).toBe(200);
    const declaredBody = (await declaredRes.json()) as HealthResponse;
    expect(declaredBody.declaredBindings).toEqual([...declared]);
  });

  test("Images binding transforms /blob/* when bound, falls back on error, and passes through when unbound", async () => {
    const store = new Map<string, { body: Uint8Array; contentType: string }>([
      ["photo.png", { body: new TextEncoder().encode("raw-png-bytes"), contentType: "image/png" }],
    ]);
    const fakeR2 = createFakeR2(store);

    // 1. Unbound Images -> passthrough
    const unbound = await createTestApp({
      MEDIA_BUCKET: fakeR2 as unknown as R2Bucket,
    });
    const passRes = await unbound.metaApp.fetch(
      new Request("http://localhost/blob/photo.png?w=400&f=webp"),
      unbound.env,
    );
    expect(passRes.status).toBe(200);
    expect(passRes.headers.get("X-Rin-Image-Transform")).toBe("passthrough");
    expect(await passRes.text()).toBe("raw-png-bytes");

    // 2. Bound Images with f=auto + Accept: image/avif
    const bound = await createTestApp({
      MEDIA_BUCKET: fakeR2 as unknown as R2Bucket,
      MY_IMAGES: createFakeImages() as unknown as ImagesBinding,
    } as Partial<RinEnv>);
    const imgRes = await bound.metaApp.fetch(
      new Request("http://localhost/blob/photo.png?w=400&f=auto", {
        headers: { Accept: "image/avif,image/webp,*/*" },
      }),
      bound.env,
    );
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("X-Rin-Image-Transform")).toBe("cf-images");
    expect(imgRes.headers.get("Content-Type")).toBe("image/avif");
    expect(imgRes.headers.get("Vary")).toContain("Accept");
    expect(await imgRes.text()).toBe("transformed:image/avif");

    // 3. Bound Images throwing -> fallback-original
    const broken = await createTestApp({
      MEDIA_BUCKET: fakeR2 as unknown as R2Bucket,
      IMAGES: createFakeImages({ shouldThrow: true }) as unknown as ImagesBinding,
    });
    const fallbackRes = await broken.metaApp.fetch(
      new Request("http://localhost/blob/photo.png?w=400&f=webp"),
      broken.env,
    );
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.headers.get("X-Rin-Image-Transform")).toBe("fallback-original");
    expect(await fallbackRes.text()).toBe("raw-png-bytes");

    // 4. Animated GIF transform preserves anim: true, prefers animated WebP (never AVIF), and passes through when unbound
    store.set("anim.gif", {
      body: new TextEncoder().encode("GIF89a-raw-animated-gif-bytes-with-extra-payload"),
      contentType: "image/gif",
    });

    const gifPassRes = await unbound.metaApp.fetch(
      new Request("http://localhost/blob/anim.gif?w=400&f=auto", {
        headers: { Accept: "image/avif,image/webp,*/*" },
      }),
      unbound.env,
    );
    expect(gifPassRes.status).toBe(200);
    expect(gifPassRes.headers.get("X-Rin-Image-Transform")).toBe("passthrough");
    expect(await gifPassRes.text()).toBe("GIF89a-raw-animated-gif-bytes-with-extra-payload");

    const gifOutputCalls: Array<{ format: string; quality?: number; anim?: boolean }> = [];
    const gifQueue = createMockTaskQueue();
    const gifBound = await createTestApp({
      MEDIA_BUCKET: fakeR2 as unknown as R2Bucket,
      IMAGES: createFakeImages({ outputCalls: gifOutputCalls }) as unknown as ImagesBinding,
      TASK_QUEUE: gifQueue.binding,
    });

    const gifWebpRes = await gifBound.metaApp.fetch(
      new Request("http://localhost/blob/anim.gif?w=400&f=auto", {
        headers: { Accept: "image/avif,image/webp,*/*" },
      }),
      gifBound.env,
    );
    expect(gifWebpRes.status).toBe(200);
    expect(gifWebpRes.headers.get("X-Rin-Image-Transform")).toBe("cf-images");
    expect(gifWebpRes.headers.get("Content-Type")).toBe("image/webp");
    expect(gifOutputCalls.at(-1)).toEqual({ format: "image/webp", quality: 82, anim: true });

    const gifOrigRes = await gifBound.metaApp.fetch(
      new Request("http://localhost/blob/anim.gif?w=400&f=auto", {
        headers: { Accept: "*/*" },
      }),
      gifBound.env,
    );
    expect(gifOrigRes.status).toBe(200);
    expect(gifOrigRes.headers.get("Content-Type")).toBe("image/gif");
    expect(gifOutputCalls.at(-1)).toEqual({ format: "image/gif", quality: 82, anim: true });

    // 5. Batch compress includes GIF when IMAGES is bound (with anim: true) and skips GIF in browser mode when unbound
    const nowIso = new Date().toISOString();
    const origGifKey = "uploads/2026/12/anim.gif";
    const origGifBytes = new Uint8Array(2048);
    origGifBytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
    store.set(origGifKey, { body: origGifBytes, contentType: "image/gif" });
    const insertGif = gifBound.sqlite
      .prepare(
        "INSERT INTO media_assets (key, url, mime_type, size_bytes, width, height, storage_backend, uploader_id, created_at) VALUES (?, ?, 'image/gif', ?, 800, 600, 'r2', 1, ?)",
      )
      .run(origGifKey, `/blob/${origGifKey}`, origGifBytes.byteLength, nowIso);
    const gifAssetId = Number(insertGif.lastInsertRowid);

    const cookie = await loginAsAdmin(gifBound.app, gifBound.env);
    const batchRes = await gifBound.app.fetch(
      new Request("http://localhost/v1/admin/media/compress-batch", {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ assetIds: [gifAssetId] }),
      }),
      gifBound.env,
    );
    expect(batchRes.status).toBe(202);
    const batchJson = (await batchRes.json()) as { ok: boolean; totalAssets: number };
    expect(batchJson.ok).toBe(true);
    expect(batchJson.totalAssets).toBe(1);
    await drainMockTaskQueue(gifQueue, gifBound.env);
    expect(gifOutputCalls.some((c) => c.format === "image/webp" && c.anim === true)).toBe(true);

    // Unbound IMAGES -> browser mode excludes GIF from pendingAssetIds
    const unboundGif = await createTestApp({
      MEDIA_BUCKET: fakeR2 as unknown as R2Bucket,
    });
    const unboundInsert = unboundGif.sqlite
      .prepare(
        "INSERT INTO media_assets (key, url, mime_type, size_bytes, width, height, storage_backend, uploader_id, created_at) VALUES (?, ?, 'image/gif', ?, 800, 600, 'r2', 1, ?)",
      )
      .run(origGifKey, `/blob/${origGifKey}`, origGifBytes.byteLength, nowIso);
    const unboundCookie = await loginAsAdmin(unboundGif.app, unboundGif.env);
    const unboundBatchRes = await unboundGif.app.fetch(
      new Request("http://localhost/v1/admin/media/compress-batch", {
        method: "POST",
        headers: { Cookie: unboundCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ assetIds: [Number(unboundInsert.lastInsertRowid)] }),
      }),
      unboundGif.env,
    );
    expect(unboundBatchRes.status).toBe(200);
    const unboundBatchJson = (await unboundBatchRes.json()) as {
      mode: string;
      totalAssets: number;
      pendingAssetIds?: number[];
    };
    expect(unboundBatchJson.mode).toBe("browser");
    expect(unboundBatchJson.totalAssets).toBe(0);
    expect(unboundBatchJson.pendingAssetIds).toEqual([]);

    // Oversized / untransformed GIF passthrough (>50MP) is not stored as a fake variant
    const passthroughApp = await createTestApp({
      MEDIA_BUCKET: fakeR2 as unknown as R2Bucket,
      IMAGES: createFakeImages({
        outputMime: "image/gif",
        outputBytes: origGifBytes,
      }) as unknown as ImagesBinding,
    });
    const passthroughInsert = passthroughApp.sqlite
      .prepare(
        "INSERT INTO media_assets (key, url, mime_type, size_bytes, width, height, storage_backend, uploader_id, created_at) VALUES (?, ?, 'image/gif', ?, 800, 600, 'r2', 1, ?)",
      )
      .run(origGifKey, `/blob/${origGifKey}`, origGifBytes.byteLength, nowIso);
    const passthroughAssetId = Number(passthroughInsert.lastInsertRowid);
    const { compressAssetWithImagesBinding } = await import(
      "../../plugins/media/src/lib/media-compress.ts"
    );
    const passthroughResult = await compressAssetWithImagesBinding(
      passthroughApp.env,
      passthroughApp.d1,
      passthroughAssetId,
    );
    expect(passthroughResult.ok).toBe(true);
    expect(passthroughResult.generatedVariants).toBe(0);

    // 6. Free-tier (unbound IMAGES) GET /blob/anim.gif?w=768 skips _variants R2 probes
    const r2GetKeys: string[] = [];
    const trackedR2 = {
      ...fakeR2,
      get: async (key: string) => {
        r2GetKeys.push(key);
        return fakeR2.get(key);
      },
    };
    const freeGifApp = await createTestApp({
      MEDIA_BUCKET: trackedR2 as unknown as R2Bucket,
    });
    const freeGifRes = await freeGifApp.metaApp.fetch(
      new Request("http://localhost/blob/anim.gif?w=768"),
      freeGifApp.env,
    );
    expect(freeGifRes.status).toBe(200);
    expect(r2GetKeys).toEqual(["anim.gif"]);

    // 7. POST /v1/admin/media/:id/variants with detectedMimeType=image/gif updates application/octet-stream asset
    const legacyInsert = unboundGif.sqlite
      .prepare(
        "INSERT INTO media_assets (key, url, mime_type, size_bytes, storage_backend, uploader_id, created_at) VALUES (?, ?, 'application/octet-stream', ?, 'r2', 1, ?)",
      )
      .run(
        "uploads/2026/12/legacy.octetstream",
        "/blob/uploads/2026/12/legacy.octetstream",
        origGifBytes.byteLength,
        nowIso,
      );
    const legacyId = Number(legacyInsert.lastInsertRowid);
    const detectForm = new FormData();
    detectForm.append("detectedMimeType", "image/gif");
    const detectRes = await unboundGif.app.fetch(
      new Request(`http://localhost/v1/admin/media/${legacyId}/variants`, {
        method: "POST",
        headers: { Cookie: unboundCookie },
        body: detectForm,
      }),
      unboundGif.env,
    );
    expect(detectRes.status).toBe(200);
    const updatedRow = unboundGif.sqlite
      .prepare("SELECT mime_type FROM media_assets WHERE id = ?")
      .get(legacyId) as { mime_type: string };
    expect(updatedRow.mime_type).toBe("image/gif");
  });

  test("Rate Limiter uses CF binding when present and falls back to memory limiter when unbound or failing", async () => {
    const calls: string[] = [];
    const { app, env } = await createTestApp({
      CUSTOM_LIMITER: createFakeRateLimiter(false, calls) as unknown as RateLimit,
    } as Partial<RinEnv>);

    const blockedRes = await app.fetch(
      new Request("http://localhost/v1/search?q=hello", {
        headers: { "CF-Connecting-IP": "1.2.3.4" },
      }),
      env,
    );
    expect(blockedRes.status).toBe(429);
    expect(blockedRes.headers.get("X-Rin-RateLimit-Backend")).toBe("cf-rate-limiter");
    expect(blockedRes.headers.get("Retry-After")).toBe("60");
    expect(calls).toEqual(["search:query:1.2.3.4"]);

    // Memory fallback when unbound
    const mem1 = await checkRateLimit(
      { DB: env.DB },
      {
        scope: "test:mem",
        key: "client-1",
        limit: 2,
        windowSec: 60,
      },
    );
    const mem2 = await checkRateLimit(
      { DB: env.DB },
      {
        scope: "test:mem",
        key: "client-1",
        limit: 2,
        windowSec: 60,
      },
    );
    const mem3 = await checkRateLimit(
      { DB: env.DB },
      {
        scope: "test:mem",
        key: "client-1",
        limit: 2,
        windowSec: 60,
      },
    );
    expect(mem1.allowed).toBe(true);
    expect(mem1.backend).toBe("memory-fallback");
    expect(mem2.allowed).toBe(true);
    expect(mem3.allowed).toBe(false);

    // Fallback to memory when CF binding throws
    const throwingEnv = {
      DB: env.DB,
      RATE_LIMITER: {
        limit: async () => {
          throw new Error("limiter down");
        },
      },
    } as unknown as RinEnv;
    const afterErr = await checkRateLimit(throwingEnv, {
      scope: "test:err",
      key: "client-2",
      limit: 1,
      windowSec: 60,
    });
    expect(afterErr.allowed).toBe(true);
    expect(afterErr.backend).toBe("memory-fallback");
  });

  test("Queue auto-detects arbitrary binding names and throws 503 when unbound", async () => {
    const sent: unknown[] = [];
    const envWithQueue = {
      DB: {} as D1Database,
      MY_JOBS: createFakeQueue(sent),
    } as unknown as RinEnv;

    await enqueueTask(envWithQueue, { type: "webhook", data: { event: "test" } });
    expect(sent.length).toBe(1);

    const unboundEnv = { DB: {} as D1Database } as unknown as RinEnv;
    await expect(
      enqueueTask(unboundEnv, { type: "webhook", data: { event: "test" } }),
    ).rejects.toThrow();
  });

  test("Workers AI auto-detects for summary, translation, queue consumer, and falls back with external API", async () => {
    const calledModels: string[] = [];
    const { sqlite, d1, app, env } = await createTestApp({
      CUSTOM_AI: createFakeAi("Workers AI concise summary", calledModels) as unknown as Ai,
    } as Partial<RinEnv>);

    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, created_at, updated_at) VALUES (1, 'ai-post', 'post', 'published', 1, 1, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (id, entry_id, locale, title, summary, ai_summary, content_md, rendered_html, plain_text, toc_json, sort_order, updated_at) VALUES (1, 1, 'en', 'Hello AI', '', '', 'Body content about edge computing', '<p>Body</p>', 'Body content about edge computing', '[]', 0, ?)",
      )
      .run(now);

    // 1. Summary via Workers AI without external API key uses default model
    const sumRes = await generateAiSummaryForEntry(d1, 1, "en", undefined, "en", env);
    expect(sumRes.ok).toBe(true);
    expect(sumRes.aiSummary).toBe("Workers AI concise summary");
    expect(calledModels[0]).toBe(DEFAULT_WORKERS_AI_MODEL);

    // 2. Queue consumer passes env so Workers AI works in handleQueue too
    let acked = false;
    await handleQueue(
      {
        queue: "rin-next-tasks",
        messages: [
          {
            id: "m1",
            timestamp: new Date(),
            attempts: 1,
            body: { type: "ai-summary", data: { entryId: 1, locale: "en" } },
            ack: () => {
              acked = true;
            },
            retry: () => {},
          },
        ],
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as MessageBatch<unknown>,
      env,
      {} as ExecutionContext,
    );
    expect(acked).toBe(true);

    // 3. Translation via Workers AI
    const rinDb = d1;
    const momentAiEnv = {
      DB: d1,
      AI: createFakeAi("Translated note via Workers AI") as unknown as Ai,
    } as RinEnv;
    const trRes = await translateWithAi(
      rinDb,
      {
        kind: "moment",
        sourceLocale: "en",
        targetLocale: "zh-CN",
        contentMd: "Hello world",
      },
      "en",
      momentAiEnv,
    );
    expect(trRes.ok).toBe(true);
    expect(trRes.contentMd).toBe("Translated note via Workers AI");

    // 4. Admin settings reports workersAiBound + workersAiBindingName and persists custom workersAiModel
    const cookie = await loginAsAdmin(app, env);
    const customWorkersAiModel = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
    const patchRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        method: "PATCH",
        headers: {
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sections: {
            ai: {
              apiUrl: "https://api.openai.com/v1",
              model: "gpt-4o-mini",
              workersAiModel: customWorkersAiModel,
              prompt: "Summarize",
              apiKey: "",
            },
          },
        }),
      }),
      env,
    );
    expect(patchRes.status).toBe(200);

    const settingsRes = await app.fetch(
      new Request("http://localhost/v1/admin/settings", {
        headers: { Cookie: cookie },
      }),
      env,
    );
    expect(settingsRes.status).toBe(200);
    const settings = (await settingsRes.json()) as AdminSettingsResponse;
    const aiSec = settings.sections.ai as {
      workersAiBound: boolean;
      workersAiBindingName: string | null;
      workersAiModel: string;
    };
    expect(aiSec.workersAiBound).toBe(true);
    expect(aiSec.workersAiBindingName).toBe("CUSTOM_AI");
    expect(aiSec.workersAiModel).toBe(customWorkersAiModel);

    // Custom Workers AI model is passed to ai.run
    const customModelSum = await generateAiSummaryForEntry(d1, 1, "en", undefined, "en", env);
    expect(customModelSum.ok).toBe(true);
    expect(calledModels.at(-1)).toBe(customWorkersAiModel);

    // 5. External API configured -> tries external API first, falls back to Workers AI (using workersAiModel) if external fails
    const fallbackCalledModels: string[] = [];
    const fallbackAiEnv = {
      DB: d1,
      AI: createFakeAi("Translated note via Workers AI", fallbackCalledModels) as unknown as Ai,
    } as RinEnv;
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('ai.config', ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
      )
      .run(
        JSON.stringify({
          apiUrl: "https://external.example.invalid/v1",
          model: "gpt-4o-mini",
          workersAiModel: customWorkersAiModel,
          prompt: "Summarize",
          apiKey: "sk-test-123",
        }),
        now,
      );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response("upstream error", { status: 500 })) as unknown as typeof fetch;
    try {
      const fallbackSum = await generateAiSummaryForEntry(
        d1,
        1,
        "en",
        undefined,
        "en",
        fallbackAiEnv,
      );
      expect(fallbackSum.ok).toBe(true);
      expect(fallbackSum.aiSummary).toBe("Translated note via Workers AI");
      expect(fallbackCalledModels).toEqual([customWorkersAiModel]);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 6. resolveWorkersAiModel honors explicit workersAiModel, legacy @cf/@hf model, and default fallback
    expect(
      resolveWorkersAiModel({
        apiUrl: "",
        model: "gpt-4o-mini",
        workersAiModel: customWorkersAiModel,
        prompt: "",
        apiKey: "",
      }),
    ).toBe(customWorkersAiModel);
    expect(
      resolveWorkersAiModel({
        apiUrl: "",
        model: "@hf/mistral/mistral-7b-instruct-v0.2",
        workersAiModel: "",
        prompt: "",
        apiKey: "",
      }),
    ).toBe("@hf/mistral/mistral-7b-instruct-v0.2");
    expect(
      resolveWorkersAiModel({
        apiUrl: "",
        model: "gpt-4o-mini",
        workersAiModel: "",
        prompt: "",
        apiKey: "",
      }),
    ).toBe(DEFAULT_WORKERS_AI_MODEL);
  });

  test("Analytics Engine dual-writes alongside D1 when bound and falls back to D1-only when unbound", async () => {
    const points: AnalyticsEngineDataPoint[] = [];
    const { app, env } = await createTestApp({
      AE_CUSTOM: createFakeAnalyticsEngine(points) as unknown as AnalyticsEngineDataset,
    } as Partial<RinEnv>);

    const visitRes = await app.fetch(
      new Request("http://localhost/v1/analytics/visit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "8.8.8.8",
          "cf-ipcountry": "JP",
        },
        body: JSON.stringify({ path: "/about" }),
      }),
      env,
    );
    expect(visitRes.status).toBe(200);
    expect(points.length).toBe(1);
    expect(points[0]?.blobs?.[0]).toBe("visit");
    expect(points[0]?.blobs?.[1]).toBe("/about");
    expect(points[0]?.blobs?.[2]).toBe("JP");
    expect(points[0]?.doubles).toEqual([1, 0]);
  });

  test("batch entry translation dispatches to Queue when bound and falls back to async execution when unbound", async () => {
    const queuedMessages: unknown[] = [];
    const queueBinding = {
      send: async (msg: unknown) => {
        queuedMessages.push(msg);
      },
      sendBatch: async (msgs: Array<{ body: unknown }>) => {
        for (const m of msgs) queuedMessages.push(m.body);
      },
    };
    const fakeAiJson = JSON.stringify({
      title: "Translated Title",
      summary: "Translated Summary",
      contentMd: "Translated **Markdown**",
    });

    // 1. Queue-bound mode
    const {
      app: queueApp,
      env: queueEnv,
      sqlite: queueSqlite,
    } = await createTestApp({
      TASKS_QUEUE: queueBinding as unknown as Queue<unknown>,
      AI: createFakeAi(fakeAiJson) as unknown as Ai,
    } as Partial<RinEnv>);
    const queueCookie = await loginAsAdmin(queueApp, queueEnv);

    const createRes = await queueApp.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: queueCookie },
        body: JSON.stringify({
          type: "post",
          status: "published",
          translations: [
            { locale: "zh-CN", title: "中文原题", summary: "中文摘要", contentMd: "中文正文" },
          ],
        }),
      }),
      queueEnv,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number };

    const batchRes = await queueApp.fetch(
      new Request("http://localhost/v1/admin/entries/translate-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: queueCookie },
        body: JSON.stringify({ targetLocales: ["en"] }),
      }),
      queueEnv,
    );
    expect(batchRes.status).toBe(202);
    const batchBody = (await batchRes.json()) as {
      mode: string;
      queuedTasks: number;
      entryCount: number;
      jobId: string;
    };
    expect(batchBody.mode).toBe("queue");
    expect(batchBody.queuedTasks).toBe(1);
    expect(batchBody.entryCount).toBe(1);
    const translateMessages = queuedMessages.filter(
      (m) => (m as { type?: string } | null)?.type === "ai-translate-entry",
    );
    expect(translateMessages.length).toBe(1);

    let acked = false;
    await handleQueue(
      {
        messages: queuedMessages.map((body, idx) => ({
          id: `msg-${idx}`,
          timestamp: new Date(),
          body,
          attempts: 1,
          ack: () => {
            acked = true;
          },
          retry: () => {},
        })),
        queue: "TASKS_QUEUE",
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as MessageBatch<unknown>,
      queueEnv,
      {} as ExecutionContext,
      TEST_BUILTIN_PLUGINS,
    );
    expect(acked).toBe(true);

    const enRow = queueSqlite
      .prepare(
        "SELECT title, content_md FROM entry_translations WHERE entry_id = ? AND locale = 'en'",
      )
      .get(created.id) as { title: string; content_md: string } | null;
    expect(enRow?.title).toBe("Translated Title");
    expect(enRow?.content_md).toBe("Translated **Markdown**");

    const statusRes = await queueApp.fetch(
      new Request("http://localhost/v1/admin/entries/translate-batch/status", {
        headers: { Cookie: queueCookie },
      }),
      queueEnv,
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      queueBound: boolean;
      job: { status: string; completed: number; failed: number } | null;
    };
    expect(statusBody.queueBound).toBe(true);
    expect(statusBody.job?.status).toBe("completed");
    expect(statusBody.job?.completed).toBe(1);
    expect(statusBody.job?.failed).toBe(0);

    // 2. Unbound Queue returns 503 queue.notConfigured, and re-running on Queue skips already-translated entries
    const {
      app: unboundApp,
      env: unboundEnv,
      sqlite: unboundSqlite,
    } = await createTestApp({
      AI: createFakeAi(fakeAiJson) as unknown as Ai,
    } as Partial<RinEnv>);
    const unboundCookie = await loginAsAdmin(unboundApp, unboundEnv);
    const nowIso = new Date().toISOString();
    unboundSqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, created_at, updated_at) VALUES (99, 'unbound-test', 'post', 'published', 1, ?, ?)",
      )
      .run(nowIso, nowIso);
    unboundSqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, toc_json, features_json, plain_text, updated_at) VALUES (99, 'zh-CN', '第二篇', '', '正文', '<p>正文</p>', '[]', '{}', '正文', ?)",
      )
      .run(nowIso);

    const unboundBatchRes = await unboundApp.fetch(
      new Request("http://localhost/v1/admin/entries/translate-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: unboundCookie },
        body: JSON.stringify({ targetLocales: ["en"] }),
      }),
      unboundEnv,
    );
    expect(unboundBatchRes.status).toBe(503);

    // Re-running without overwrite on Queue-bound env skips already-translated entries
    const noopRes = await queueApp.fetch(
      new Request("http://localhost/v1/admin/entries/translate-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: queueCookie },
        body: JSON.stringify({ targetLocales: ["en"] }),
      }),
      queueEnv,
    );
    expect(noopRes.status).toBe(200);
    const noopBody = (await noopRes.json()) as { queuedTasks: number };
    expect(noopBody.queuedTasks).toBe(0);

    // 3. Unconfigured AI fails fast with 400
    const { app: noAiApp, env: noAiEnv } = await createTestApp();
    const noAiCookie = await loginAsAdmin(noAiApp, noAiEnv);
    const failRes = await noAiApp.fetch(
      new Request("http://localhost/v1/admin/entries/translate-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: noAiCookie },
        body: JSON.stringify({ targetLocales: ["en"] }),
      }),
      noAiEnv,
    );
    expect(failRes.status).toBe(400);

    // 4. Browser-chunked mode (clientDriven: true without Queue) + /step + stale recovery + /cancel
    const clientBatchRes = await unboundApp.fetch(
      new Request("http://localhost/v1/admin/entries/translate-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: unboundCookie },
        body: JSON.stringify({ targetLocales: ["en"], overwrite: true, clientDriven: true }),
      }),
      unboundEnv,
    );
    expect(clientBatchRes.status).toBe(200);
    const clientBatchBody = (await clientBatchRes.json()) as {
      mode: string;
      jobId: string;
      queuedTasks: number;
      pendingTasks: Array<{
        entryId: number;
        sourceLocale: string;
        targetLocale: string;
        overwrite: boolean;
      }>;
    };
    expect(clientBatchBody.mode).toBe("browser");
    expect(clientBatchBody.queuedTasks).toBe(1);
    expect(clientBatchBody.pendingTasks).toHaveLength(1);

    const stepRes = await unboundApp.fetch(
      new Request("http://localhost/v1/admin/entries/translate-batch/step", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: unboundCookie },
        body: JSON.stringify({
          jobId: clientBatchBody.jobId,
          ...clientBatchBody.pendingTasks[0]!,
        }),
      }),
      unboundEnv,
    );
    expect(stepRes.status).toBe(200);
    const stepBody = (await stepRes.json()) as {
      ok: boolean;
      job: { status: string; completed: number; total: number } | null;
    };
    expect(stepBody.ok).toBe(true);
    expect(stepBody.job?.status).toBe("completed");
    expect(stepBody.job?.completed).toBe(1);

    // Stale async job (>90s without update) auto-marks as failed on status read
    const staleIso = new Date(Date.now() - 120_000).toISOString();
    unboundSqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
      )
      .run(
        "ai.translate_job",
        JSON.stringify({
          id: "stale-job-1",
          mode: "async",
          status: "running",
          total: 87,
          completed: 9,
          failed: 0,
          skipped: 0,
          startedAt: staleIso,
          updatedAt: staleIso,
          finishedAt: null,
        }),
        staleIso,
      );
    const staleStatusRes = await unboundApp.fetch(
      new Request("http://localhost/v1/admin/entries/translate-batch/status", {
        headers: { Cookie: unboundCookie },
      }),
      unboundEnv,
    );
    expect(staleStatusRes.status).toBe(200);
    const staleStatusBody = (await staleStatusRes.json()) as {
      job: { id: string; status: string; completed: number } | null;
    };
    expect(staleStatusBody.job?.id).toBe("stale-job-1");
    expect(staleStatusBody.job?.status).toBe("failed");
    expect(staleStatusBody.job?.completed).toBe(9);

    // Active running job can be cancelled explicitly via /cancel
    const freshIso = new Date().toISOString();
    unboundSqlite
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
      )
      .run(
        "ai.translate_job",
        JSON.stringify({
          id: "active-job-1",
          mode: "browser",
          status: "running",
          total: 10,
          completed: 2,
          failed: 0,
          skipped: 0,
          startedAt: freshIso,
          updatedAt: freshIso,
          finishedAt: null,
        }),
        freshIso,
      );
    const cancelRes = await unboundApp.fetch(
      new Request("http://localhost/v1/admin/entries/translate-batch/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: unboundCookie },
        body: JSON.stringify({ jobId: "active-job-1" }),
      }),
      unboundEnv,
    );
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as {
      ok: boolean;
      job: { id: string; status: string } | null;
    };
    expect(cancelBody.ok).toBe(true);
    expect(cancelBody.job?.id).toBe("active-job-1");
    expect(cancelBody.job?.status).toBe("failed");
  });
});
