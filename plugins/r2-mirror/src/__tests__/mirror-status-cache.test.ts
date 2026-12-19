import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import type { MirrorStatusDTO, MirrorSyncJobDTO } from "@openrin/blog-core/contracts";
import { RENDER_VERSION } from "@openrin/markdown/edge";
import { Router, type ServerEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  getMirrorStatusCacheSizeForTest,
  invalidateMirrorStatusCache,
  MIRROR_STATUS_CACHE_MAX,
  MIRROR_STATUS_CACHE_TTL_MS,
  readMirrorStatusSnapshot,
} from "../mirror/status-cache.ts";
import {
  clearMirrorDirty,
  markMirrorDirty,
  writeMirrorManifest,
  writeMirrorSyncProgress,
} from "../mirror/storage.ts";
import { MANIFEST_KEY, MIRROR_DIRTY_KEY, PROGRESS_KEY, SUMMARY_KEY } from "../mirror/types.ts";
import { createAdminMirrorRoutes } from "../server/routes.ts";
import type { MirrorSyncHandler } from "../server/types.ts";

afterEach(() => {
  invalidateMirrorStatusCache();
});

function createMockBucket() {
  const stored = new Map<string, string>();
  const getCalls: string[] = [];
  const putCalls: string[] = [];
  const deleteCalls: string[] = [];

  const bucket = {
    get: async (key: string) => {
      getCalls.push(key);
      const val = stored.get(key);
      if (val === undefined) return null;
      return {
        key,
        etag: "etag-1",
        text: async () => val,
      };
    },
    put: async (key: string, val: string | Uint8Array) => {
      putCalls.push(key);
      stored.set(key, typeof val === "string" ? val : new TextDecoder().decode(val));
      return { key, etag: "etag-2" };
    },
    delete: async (keys: string | string[]) => {
      if (Array.isArray(keys)) {
        for (const k of keys) {
          deleteCalls.push(k);
          stored.delete(k);
        }
      } else {
        deleteCalls.push(keys);
        stored.delete(keys);
      }
    },
    head: async () => null,
    list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
    createMultipartUpload: async () => ({}),
  } as unknown as R2Bucket;

  return { bucket, stored, getCalls, putCalls, deleteCalls };
}

function createStatusApp(onMirrorSync?: MirrorSyncHandler) {
  const app = new Router<ServerEnv>();
  app.use("*", async (c, next) => {
    c.set("user", {
      id: 1,
      role: "admin",
      permissions: ["site:manage"],
    } as unknown as ServerEnv["Variables"]["user"]);
    await next();
  });
  app.route(
    "/",
    createAdminMirrorRoutes(() => onMirrorSync),
  );
  return app;
}

describe("r2-mirror status summary & isolate cache", () => {
  test("fast-path reads _rin_mirror_summary.json and never reads _rin_mirror_manifest.json", async () => {
    const { bucket, stored, getCalls } = createMockBucket();
    stored.set(
      MANIFEST_KEY,
      JSON.stringify({
        epoch: 9,
        keys: Array.from({ length: 200 }, (_, i) => `post/p-${i}/index.html`),
        entryKeys: {},
      }),
    );
    stored.set(
      SUMMARY_KEY,
      JSON.stringify({
        epoch: 9,
        pageCount: 200,
        updatedAt: "2026-12-19T12:00:00.000Z",
      }),
    );

    const app = createStatusApp();
    const res = await app.fetch(new Request("https://blog.example/status"), {
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example",
    } as unknown as ServerEnv["Bindings"]);
    expect(res.status).toBe(200);

    const body = (await res.json()) as MirrorStatusDTO;
    expect(body).toEqual({
      bound: true,
      bindingName: "SITE_BUCKET",
      initialized: true,
      pageCount: 200,
      epoch: 9,
      siteOrigin: "https://blog.example",
      job: null,
      needsRebuild: false,
      dirtyUpdatedAt: null,
      staleEntryCount: 0,
    });
    expect(getCalls).toContain(SUMMARY_KEY);
    expect(getCalls).toContain(PROGRESS_KEY);
    expect(getCalls).toContain(MIRROR_DIRTY_KEY);
    expect(getCalls).not.toContain(MANIFEST_KEY);
  });

  test("falls back to manifest and lazily backfills summary when summary is missing", async () => {
    const { bucket, stored, getCalls, putCalls } = createMockBucket();
    stored.set(
      MANIFEST_KEY,
      JSON.stringify({
        epoch: 7,
        keys: ["index.html", "post/a/index.html", "post/b/index.html"],
        entryKeys: { "1": ["post/a/index.html"] },
      }),
    );

    const first = await readMirrorStatusSnapshot(bucket, { prefix: "SITE_BUCKET", now: 1_000 });
    expect(first).toEqual({
      initialized: true,
      pageCount: 3,
      epoch: 7,
      job: null,
      needsRebuild: false,
      dirtyUpdatedAt: null,
    });
    expect(getCalls).toContain(SUMMARY_KEY);
    expect(getCalls).toContain(MANIFEST_KEY);
    expect(putCalls).toContain(SUMMARY_KEY);

    const backfilled = JSON.parse(stored.get(SUMMARY_KEY)!) as {
      epoch: number;
      pageCount: number;
      updatedAt: string;
    };
    expect(backfilled.epoch).toBe(7);
    expect(backfilled.pageCount).toBe(3);
    expect(typeof backfilled.updatedAt).toBe("string");

    // Simulate cold isolate: clear isolate cache and confirm next read uses summary without manifest
    invalidateMirrorStatusCache(bucket);
    getCalls.length = 0;

    const second = await readMirrorStatusSnapshot(bucket, { prefix: "SITE_BUCKET", now: 2_000 });
    expect(second).toEqual(first);
    expect(getCalls).toContain(SUMMARY_KEY);
    expect(getCalls).not.toContain(MANIFEST_KEY);
  });

  test("recovers from malformed summary via manifest fallback and preserves null epoch on legacy manifest", async () => {
    const { bucket, stored, getCalls } = createMockBucket();
    stored.set(SUMMARY_KEY, "{not valid json");
    stored.set(
      MANIFEST_KEY,
      JSON.stringify({
        keys: ["index.html"],
        entryKeys: {},
      }),
    );

    const snapshot = await readMirrorStatusSnapshot(bucket, { prefix: "SITE_BUCKET", now: 1_000 });
    expect(snapshot).toEqual({
      initialized: true,
      pageCount: 1,
      epoch: null,
      job: null,
      needsRebuild: false,
      dirtyUpdatedAt: null,
    });
    expect(getCalls).toContain(MANIFEST_KEY);
  });

  test("caches idle status within TTL and invalidates on write, dirty, clear, progress, and POST /sync", async () => {
    const { bucket, stored, getCalls } = createMockBucket();
    const baseTime = 1_700_000_000_000;
    await writeMirrorManifest(bucket, {
      epoch: 1,
      keys: ["index.html", "archive/index.html"],
      entryKeys: {},
    });

    // 1. First read populates isolate cache
    const s1 = await readMirrorStatusSnapshot(bucket, { prefix: "SITE_BUCKET", now: baseTime });
    expect(s1.pageCount).toBe(2);
    expect(getCalls.length).toBeGreaterThan(0);

    // 2. Second read within TTL hits isolate cache (0 R2 gets)
    getCalls.length = 0;
    const s2 = await readMirrorStatusSnapshot(bucket, {
      prefix: "SITE_BUCKET",
      now: baseTime + MIRROR_STATUS_CACHE_TTL_MS - 1,
    });
    expect(s2).toEqual(s1);
    expect(getCalls).toHaveLength(0);

    // 3. writeMirrorManifest updates summary and invalidates cache
    await writeMirrorManifest(bucket, {
      epoch: 2,
      keys: ["index.html", "archive/index.html", "post/new/index.html"],
      entryKeys: {},
    });
    getCalls.length = 0;
    const s3 = await readMirrorStatusSnapshot(bucket, {
      prefix: "SITE_BUCKET",
      now: baseTime + 10,
    });
    expect(s3.epoch).toBe(2);
    expect(s3.pageCount).toBe(3);
    expect(getCalls).not.toContain(MANIFEST_KEY);

    // 4. markMirrorDirty invalidates cache
    await markMirrorDirty(bucket, "PATCH /api/v1/admin/settings");
    const s4 = await readMirrorStatusSnapshot(bucket, {
      prefix: "SITE_BUCKET",
      now: baseTime + 20,
    });
    expect(s4.needsRebuild).toBe(true);
    expect(typeof s4.dirtyUpdatedAt).toBe("string");

    // 5. clearMirrorDirty invalidates cache
    await clearMirrorDirty(bucket);
    const s5 = await readMirrorStatusSnapshot(bucket, {
      prefix: "SITE_BUCKET",
      now: baseTime + 30,
    });
    expect(s5.needsRebuild).toBe(false);
    expect(s5.dirtyUpdatedAt).toBeNull();

    // 6. writeMirrorSyncProgress invalidates cache; running job bypasses TTL cache
    const runningJob: MirrorSyncJobDTO = {
      status: "running",
      total: 10,
      completed: 3,
      written: 3,
      deleted: 0,
      purged: 0,
      startedAt: new Date(baseTime).toISOString(),
      updatedAt: new Date(baseTime).toISOString(),
      finishedAt: null,
      durationMs: null,
    };
    await writeMirrorSyncProgress(bucket, runningJob);
    getCalls.length = 0;
    const s6 = await readMirrorStatusSnapshot(bucket, {
      prefix: "SITE_BUCKET",
      now: baseTime + 40,
    });
    expect(s6.job?.status).toBe("running");
    expect(s6.job?.completed).toBe(3);
    expect(getCalls.length).toBeGreaterThan(0);

    // Subsequent poll while running MUST hit R2 again (not cached)
    stored.set(PROGRESS_KEY, JSON.stringify({ ...runningJob, completed: 7, written: 7 }));
    getCalls.length = 0;
    const s7 = await readMirrorStatusSnapshot(bucket, {
      prefix: "SITE_BUCKET",
      now: baseTime + 41,
    });
    expect(s7.job?.completed).toBe(7);
    expect(getCalls).toContain(PROGRESS_KEY);

    // 7. Complete job and verify POST /sync invalidates cache
    await writeMirrorSyncProgress(bucket, {
      ...runningJob,
      status: "completed",
      completed: 10,
      written: 10,
      finishedAt: new Date(baseTime + 50).toISOString(),
      durationMs: 50,
    });
    const app = createStatusApp(async () => ({
      ok: true,
      scope: "full",
      written: 3,
      deleted: 0,
      purged: 0,
      durationMs: 12,
    }));
    const env = {
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example",
    } as unknown as ServerEnv["Bindings"];
    const firstHttp = await app.fetch(new Request("https://blog.example/status"), env);
    expect(((await firstHttp.json()) as MirrorStatusDTO).pageCount).toBe(3);

    const syncRes = await app.fetch(
      new Request("https://blog.example/sync", { method: "POST" }),
      env,
    );
    expect(syncRes.status).toBe(200);

    getCalls.length = 0;
    const afterSync = await app.fetch(new Request("https://blog.example/status"), env);
    expect(((await afterSync.json()) as MirrorStatusDTO).pageCount).toBe(3);
    expect(getCalls).toContain(SUMMARY_KEY);
  });

  test("unbound status response keeps exact DTO shape", async () => {
    const app = createStatusApp();
    const res = await app.fetch(new Request("https://blog.example/status"), {
      SITE_ORIGIN: "https://blog.example",
    } as unknown as ServerEnv["Bindings"]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      bound: false,
      bindingName: null,
      initialized: false,
      pageCount: 0,
      epoch: null,
      siteOrigin: "https://blog.example",
      job: null,
      needsRebuild: false,
      dirtyUpdatedAt: null,
      staleEntryCount: 0,
    });
  });

  test("GET /status returns accurate staleEntryCount and degrades to 0 when table is missing", async () => {
    const { bucket, stored } = createMockBucket();
    stored.set(
      SUMMARY_KEY,
      JSON.stringify({ epoch: 3, pageCount: 5, updatedAt: "2026-12-19T12:00:00.000Z" }),
    );
    const app = createStatusApp();

    // 1. Missing entry_translations table -> safely degrades to 0
    const emptySqlite = new Database(":memory:");
    const missingTableRes = await app.fetch(new Request("https://blog.example/status"), {
      DB: createSqliteD1Mock(emptySqlite),
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example",
    } as unknown as ServerEnv["Bindings"]);
    expect(missingTableRes.status).toBe(200);
    expect(((await missingTableRes.json()) as MirrorStatusDTO).staleEntryCount).toBe(0);

    // 2. Table present with 2 stale rows and 1 fresh row -> staleEntryCount: 2
    const sqlite = new Database(":memory:");
    sqlite.exec(
      "CREATE TABLE entry_translations (entry_id INTEGER, locale TEXT, render_version INTEGER);",
    );
    const insert = sqlite.prepare(
      "INSERT INTO entry_translations (entry_id, locale, render_version) VALUES (?, ?, ?)",
    );
    insert.run(1, "en", RENDER_VERSION);
    insert.run(2, "en", RENDER_VERSION - 1);
    insert.run(3, "zh-CN", 1);

    const staleRes = await app.fetch(new Request("https://blog.example/status"), {
      DB: createSqliteD1Mock(sqlite),
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example",
    } as unknown as ServerEnv["Bindings"]);
    expect(staleRes.status).toBe(200);
    expect(((await staleRes.json()) as MirrorStatusDTO).staleEntryCount).toBe(2);

    // 3. Updating all rows to current RENDER_VERSION -> staleEntryCount: 0
    sqlite.prepare("UPDATE entry_translations SET render_version = ?").run(RENDER_VERSION);
    const freshRes = await app.fetch(new Request("https://blog.example/status"), {
      DB: createSqliteD1Mock(sqlite),
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example",
    } as unknown as ServerEnv["Bindings"]);
    expect(freshRes.status).toBe(200);
    expect(((await freshRes.json()) as MirrorStatusDTO).staleEntryCount).toBe(0);
  });

  test("isolate status cache stays strictly bounded at max 8 entries", async () => {
    const buckets: R2Bucket[] = [];
    for (let i = 0; i < MIRROR_STATUS_CACHE_MAX + 5; i += 1) {
      const { bucket, stored } = createMockBucket();
      stored.set(
        SUMMARY_KEY,
        JSON.stringify({ epoch: i + 1, pageCount: i + 1, updatedAt: "2026-12-19T00:00:00.000Z" }),
      );
      buckets.push(bucket);
      await readMirrorStatusSnapshot(bucket, { prefix: "SITE_BUCKET", now: 1_000 + i });
    }
    expect(getMirrorStatusCacheSizeForTest()).toBe(MIRROR_STATUS_CACHE_MAX);
  });
});
