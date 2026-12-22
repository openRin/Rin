import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { CacheNoticeDTO } from "@openrin/contracts";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { RinEnv } from "@openrin/server";
import {
  createBackgroundJob,
  findActiveJobByDedupeKey,
  getJobById,
  scheduleDebouncedBackgroundJob,
} from "@openrin/server/task-manager";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { prepareMirrorPlan } from "../mirror/plan.ts";
import { readMirrorStatusSnapshot } from "../mirror/status-cache.ts";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import {
  DEPLOY_NONCE_HEADER,
  DEPLOY_NONCE_KEY,
  MANIFEST_KEY,
  MIRROR_DIRTY_KEY,
  SUMMARY_KEY,
} from "../mirror/types.ts";
import { collectMirrorCacheNotices, handleMirrorRunNow } from "../server/cache-notices.ts";
import { handleMirrorAfterApiMutation, handleMirrorQueueBatch } from "../server/mirror-hooks.ts";
import { createAdminMirrorRoutes, createPublicMirrorRoutes } from "../server/routes.ts";

function createRealTestDb() {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL DEFAULT 'post',
      status TEXT NOT NULL DEFAULT 'draft',
      author_id INTEGER NOT NULL DEFAULT 1,
      cover_image TEXT,
      pinned INTEGER NOT NULL DEFAULT 0,
      pinned_at TEXT,
      listed INTEGER NOT NULL DEFAULT 1,
      password_hash TEXT,
      password_hint TEXT,
      published_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS entry_translations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL,
      locale TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      ai_summary TEXT,
      content_md TEXT NOT NULL DEFAULT '',
      rendered_html TEXT NOT NULL DEFAULT '',
      toc_json TEXT NOT NULL DEFAULT '[]',
      features_json TEXT NOT NULL DEFAULT '{}',
      render_version INTEGER NOT NULL DEFAULT 0,
      render_mode TEXT NOT NULL DEFAULT 'edge-fallback',
      plain_text TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS entry_tags (
      entry_id INTEGER NOT NULL,
      tag_id INTEGER NOT NULL
    );
  `);
  return { sqlite, db: createSqliteD1Mock(sqlite) as unknown as D1Database };
}

function createMemoryR2(initial?: Record<string, string>) {
  const stored = new Map<string, string>(Object.entries(initial ?? {}));
  const bucket = {
    get: async (key: string) => {
      const val = stored.get(key);
      return val !== undefined ? { text: async () => val } : null;
    },
    put: async (key: string, val: string) => {
      stored.set(key, String(val));
    },
    delete: async (key: string) => {
      stored.delete(key);
    },
    head: async () => null,
    list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
  } as unknown as R2Bucket;
  return { bucket, stored };
}

describe("r2-mirror unified task manager integration", () => {
  test("affectedPaths dispatch coalesces deps mirror:sync messages via mirror:deps", async () => {
    const { sqlite, db } = createRealTestDb();
    const { bucket } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 1,
        keys: ["index.html", "post/alpha/index.html", "post/beta/index.html"],
        entryKeys: { "1": ["post/alpha/index.html"], "2": ["post/beta/index.html"] },
      }),
    });
    sqlite.exec(`
      INSERT INTO site_settings (key, value_json, is_public) VALUES
        ('i18n.config', '{"defaultLocale":"en","enabledLocales":["en","zh-CN"]}', 1),
        ('site.initialized', 'true', 0);
      INSERT INTO entries (id, slug, type, status, listed, published_at) VALUES
        (1, 'alpha', 'post', 'published', 1, '2026-01-01T00:00:00.000Z'),
        (2, 'beta', 'post', 'published', 1, '2026-01-02T00:00:00.000Z');
    `);
    const sent: Array<{ body: unknown; options?: { delaySeconds?: number } }> = [];
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example.com",
      TASK_QUEUE: {
        send: async (body: unknown, options?: { delaySeconds?: number }) => {
          sent.push({ body, options });
        },
      },
    } as unknown as RinEnv;

    await handleMirrorAfterApiMutation({
      request: new Request("https://blog.example.com/api/v1/admin/entries/1", { method: "PUT" }),
      env,
      pathname: "/api/v1/admin/entries/1",
      method: "PUT",
      origin: "https://blog.example.com",
      mutatedTags: ["entry:1"],
      affectedPaths: ["/post/alpha", "/zh-cn/post/alpha"],
      overflow: false,
      structuralTables: [],
      parsedBody: null,
      response: new Response("{}", { status: 200 }),
    });
    await handleMirrorAfterApiMutation({
      request: new Request("https://blog.example.com/api/v1/admin/entries/2", { method: "PUT" }),
      env,
      pathname: "/api/v1/admin/entries/2",
      method: "PUT",
      origin: "https://blog.example.com",
      mutatedTags: ["entry:2"],
      affectedPaths: ["/post/beta", "/zh-cn/post/beta"],
      overflow: false,
      structuralTables: [],
      parsedBody: null,
      response: new Response("{}", { status: 200 }),
    });

    expect(sent.length).toBeGreaterThanOrEqual(2);
    const depsJob = await findActiveJobByDedupeKey(db, "mirror:deps");
    expect(depsJob).not.toBeNull();
    expect(depsJob!.status).toBe("scheduled");
    expect(depsJob!.generation).toBe(2);
    expect(depsJob!.meta?.paths).toEqual([
      "/post/alpha",
      "/zh-cn/post/alpha",
      "/post/beta",
      "/zh-cn/post/beta",
    ]);
    const depsRows = sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM background_jobs WHERE dedupe_key = 'mirror:deps'")
      .get() as { cnt: number };
    expect(depsRows.cnt).toBe(1);

    // Enqueueing mirror:full cancels pending scheduled mirror:deps
    await handleMirrorAfterApiMutation({
      request: new Request("https://blog.example.com/api/v1/admin/theme", { method: "PATCH" }),
      env,
      pathname: "/api/v1/admin/theme",
      method: "PATCH",
      origin: "https://blog.example.com",
      mutatedTags: ["site:theme"],
      affectedPaths: [],
      overflow: true,
      structuralTables: [],
      parsedBody: null,
      response: new Response("{}", { status: 200 }),
    });
    const cancelledDeps = await getJobById(db, depsJob!.id);
    expect(cancelledDeps?.status).toBe("cancelled");

    // While mirror:full is scheduled, rapid API deps mutations do not spawn a redundant mirror:deps job
    const sentBeforeSuppressed = sent.length;
    await handleMirrorAfterApiMutation({
      request: new Request("https://blog.example.com/api/v1/admin/entries/1", { method: "PUT" }),
      env,
      pathname: "/api/v1/admin/entries/1",
      method: "PUT",
      origin: "https://blog.example.com",
      mutatedTags: ["entry:1"],
      affectedPaths: ["/post/alpha"],
      overflow: false,
      structuralTables: [],
      parsedBody: null,
      response: new Response("{}", { status: 200 }),
    });
    expect(sent.length).toBe(sentBeforeSuppressed);
    expect(await findActiveJobByDedupeKey(db, "mirror:deps")).toBeNull();

    const hotPlan = await prepareMirrorPlan(env, {
      scope: "deps",
      paths: ["/post/alpha", "/zh-cn/post/alpha"],
    });
    expect(hotPlan).not.toBeNull();
    expect(hotPlan!.pathsToWrite).toEqual(["/post/alpha", "/zh-cn/post/alpha"]);
  });

  test("site-wide changes debounce mirror:full and handleMirrorRunNow dispatches immediately", async () => {
    const { db } = createRealTestDb();
    const { bucket } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({ epoch: 1, keys: ["index.html"], entryKeys: {} }),
    });
    const sent: Array<{ body: unknown; options?: { delaySeconds?: number } }> = [];
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example.com",
      TASK_QUEUE: {
        send: async (body: unknown, options?: { delaySeconds?: number }) => {
          sent.push({ body, options });
        },
      },
    } as unknown as RinEnv;

    await handleMirrorAfterApiMutation({
      request: new Request("https://blog.example.com/api/v1/admin/theme", { method: "PATCH" }),
      env,
      pathname: "/api/v1/admin/theme",
      method: "PATCH",
      origin: "https://blog.example.com",
      mutatedTags: ["site:theme"],
      affectedPaths: [],
      overflow: true,
      structuralTables: [],
      parsedBody: null,
      response: new Response("{}", { status: 200 }),
    });

    const scheduled = await findActiveJobByDedupeKey(db, "mirror:full");
    expect(scheduled).not.toBeNull();
    expect(scheduled!.status).toBe("scheduled");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.options?.delaySeconds).toBe(20);

    // Triggering handleMirrorRunNow dispatches immediately without delaySeconds
    const handled = await handleMirrorRunNow({
      env,
      job: scheduled!,
      origin: "https://blog.example.com",
    });
    expect(handled).toBe(true);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.options?.delaySeconds).toBeUndefined();
    expect((sent[1]!.body as { _job?: { id: string } })._job?.id).toBe(scheduled!.id);
  });

  test("4-layer R2 Mirror 404 defenses auto-bootstrap initialized sites and skip uninitialized sites", async () => {
    const { sqlite, db } = createRealTestDb();
    const { bucket, stored } = createMemoryR2();
    const sent: Array<{ body: unknown; options?: { delaySeconds?: number } }> = [];
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example.com",
      TASK_QUEUE: {
        send: async (body: unknown, options?: { delaySeconds?: number }) => {
          sent.push({ body, options });
        },
      },
    } as unknown as RinEnv;

    // Layer 2: deploy-refresh bootstrap skips when site.initialized is false
    const app = createPublicMirrorRoutes();
    const nonce1 = "a".repeat(64);
    stored.set(DEPLOY_NONCE_KEY, JSON.stringify({ nonce: nonce1, expiresAt: Date.now() + 60_000 }));
    const res1 = await app.fetch(
      new Request("https://blog.example.com/deploy-refresh", {
        method: "POST",
        headers: { [DEPLOY_NONCE_HEADER]: nonce1, "X-Rin-Mirror-Bootstrap": "1" },
      }),
      env,
    );
    expect(res1.status).toBe(200);
    expect(await res1.json()).toEqual({ ok: true, queued: false, skipped: "site-uninitialized" });

    // Layer 3: prepareMirrorPlan skips missing manifest on uninitialized site
    expect(await prepareMirrorPlan(env, { scope: "entry", entryId: 1 })).toBeNull();

    // Mark site initialized
    sqlite.exec(`
      INSERT INTO site_settings (key, value_json, is_public) VALUES
        ('site.initialized', 'true', 1),
        ('i18n.config', '{"defaultLocale":"en","enabledLocales":["en"]}', 1),
        ('modules.states', '{"moments":false,"friends":false,"categories":false}', 1);
      INSERT INTO entries (id, slug, type, status, listed, published_at) VALUES
        (1, 'hello', 'post', 'published', 1, '2026-01-01T00:00:00.000Z');
    `);

    // Layer 3: prepareMirrorPlan upgrades missing manifest to full with home-first ordering
    const upgraded = await prepareMirrorPlan(env, { scope: "entry", entryId: 1 });
    expect(upgraded).not.toBeNull();
    expect(upgraded!.scope).toBe("full");
    expect(upgraded!.pathsToWrite[0]).toBe("/");

    // Layer 4: collectMirrorCacheNotices auto-bootstraps mirror:full idempotently and emits blocking notice
    const notices: CacheNoticeDTO[] = [];
    await collectMirrorCacheNotices({
      db,
      env,
      origin: "https://blog.example.com",
      notices,
    });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.blocking).toBe(true);
    expect(notices[0]!.id).toBe("r2-mirror:uninitialized");
    expect(notices[0]!.title).toBe("adminSettings.mirrorNoticeInitTitle");
    expect(notices[0]!.description).toBe("adminSettings.mirrorNoticeInitDesc");
    expect(notices[0]!.progress).toBeDefined();
    expect(sent).toHaveLength(1);
    const bootstrappedJob = await findActiveJobByDedupeKey(db, "mirror:full");
    expect(bootstrappedJob).not.toBeNull();

    // Second call is idempotent (does not enqueue a duplicate job)
    const notices2: CacheNoticeDTO[] = [];
    await collectMirrorCacheNotices({
      db,
      env,
      origin: "https://blog.example.com",
      notices: notices2,
    });
    expect(sent).toHaveLength(1);
    expect(notices2).toHaveLength(1);
    expect(notices2[0]!.progress).toBeDefined();

    // Layer 1: POST /api/v1/setup triggers immediate mirror:full bootstrap
    await handleMirrorAfterApiMutation({
      request: new Request("https://blog.example.com/api/v1/setup", { method: "POST" }),
      env,
      pathname: "/api/v1/setup",
      method: "POST",
      origin: "https://blog.example.com",
      mutatedTags: [],
      affectedPaths: [],
      overflow: false,
      structuralTables: [],
      parsedBody: null,
      response: new Response("{}", { status: 201 }),
    });
    expect(sent).toHaveLength(2);
    const setupJobId = (sent[1]!.body as { _job?: { id: string } })._job?.id;
    expect(setupJobId).toBeTruthy();
    const setupJob = await getJobById(db, setupJobId!);
    expect(setupJob?.status).toBe("queued");
  });

  test("handleMirrorQueueBatch propagates provenance mutatedTags via reverse index", async () => {
    const { sqlite, db } = createRealTestDb();
    sqlite.exec(`
      INSERT INTO page_input_deps (tag, path) VALUES ('table:friend_circle_items', '/circle');
    `);
    const { bucket } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 1,
        keys: ["index.html", "circle/index.html"],
        entryKeys: {},
      }),
    });
    const sent: Array<{ body: unknown; options?: { delaySeconds?: number } }> = [];
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example.com",
      TASK_QUEUE: {
        send: async (body: unknown, options?: { delaySeconds?: number }) => {
          sent.push({ body, options });
        },
      },
    } as unknown as RinEnv;

    const batch = {
      messages: [
        {
          body: { type: "friend-circle:sync-source", data: { sourceId: 3 } },
          ack() {},
          retry() {},
        },
      ],
    } as unknown as MessageBatch<unknown>;

    await handleMirrorQueueBatch(batch, env, async () => ({
      invalidated: true,
      mutatedTags: ["table:friend_circle_items"],
    }));

    expect(sent).toHaveLength(1);
    expect((sent[0]!.body as { data?: { scope?: string; paths?: string[] } }).data).toMatchObject({
      scope: "deps",
      paths: ["/circle"],
    });
  });

  test("generation-guarded finalize does not overwrite a newer scheduled generation and hot tier preserves entryTags for tail", async () => {
    const { sqlite, db } = createRealTestDb();
    const { bucket } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 1,
        keys: ["index.html", "post/alpha/index.html", "tags/old-tag/index.html"],
        entryKeys: { "1": ["post/alpha/index.html"] },
        entryTags: { "1": ["old-tag"] },
      }),
    });
    sqlite.exec(`
      INSERT INTO site_settings (key, value_json, is_public) VALUES
        ('i18n.config', '{"defaultLocale":"en","enabledLocales":["en"]}', 1),
        ('site.initialized', 'true', 1);
      INSERT INTO entries (id, slug, type, status, listed, published_at) VALUES
        (1, 'alpha', 'post', 'published', 1, '2026-01-01T00:00:00.000Z');
    `);
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example.com",
      TASK_QUEUE: { send: async () => {} },
    } as unknown as RinEnv;

    // Hot plan must preserve manifest entryTags & prev entryKeys so tail computes accurate tag removals
    const hotPlan = await prepareMirrorPlan(env, { scope: "entry", entryId: 1, tier: "hot" });
    expect(hotPlan).not.toBeNull();
    expect(hotPlan!.entryTags).toEqual({ "1": ["old-tag"] });
    expect(hotPlan!.keysToDelete).toEqual([]);

    // Generation-guarded finish must not clobber a newer bumped scheduled generation
    const job1 = (
      await scheduleDebouncedBackgroundJob(db, env, {
        type: "mirror:sync",
        data: { origin: "https://blog.example.com" },
        dedupeKey: "mirror:full",
        delaySeconds: 20,
        pluginId: "r2-mirror",
      })
    ).job!;
    const job2 = (
      await scheduleDebouncedBackgroundJob(db, env, {
        type: "mirror:sync",
        data: { origin: "https://blog.example.com" },
        dedupeKey: "mirror:full",
        delaySeconds: 20,
        pluginId: "r2-mirror",
      })
    ).job!;
    expect(job2.id).toBe(job1.id);
    expect(job2.generation).toBe(2);

    await finishMirrorTaskIfLive(db, job1.id, 1, "completed");
    const afterStaleFinish = await getJobById(db, job1.id);
    expect(afterStaleFinish?.status).toBe("scheduled");
    expect(afterStaleFinish?.generation).toBe(2);

    // Recent failed mirror:full suppresses infinite auto-bootstrap in collectMirrorCacheNotices
    const emptyR2 = createMemoryR2();
    const sent: unknown[] = [];
    const failedEnv = {
      DB: db,
      SITE_BUCKET: emptyR2.bucket,
      SITE_ORIGIN: "https://blog.example.com",
      TASK_QUEUE: { send: async (m: unknown) => sent.push(m) },
    } as unknown as RinEnv;
    await finishMirrorTaskIfLive(db, job2.id, 2, "failed", { error: "R2 timeout" });
    const failedNotices: CacheNoticeDTO[] = [];
    await collectMirrorCacheNotices({
      db,
      env: failedEnv,
      origin: "https://blog.example.com",
      notices: failedNotices,
    });
    expect(sent).toHaveLength(0);
    expect(failedNotices).toHaveLength(1);
    expect(failedNotices[0]!.action?.kind).toBe("sync");
    expect(failedNotices[0]!.action?.label).toBe("adminSettings.mirrorNoticeSyncNow");
    void createBackgroundJob;
  });

  test("notification channel edits never mark mirror dirty or enqueue sync, and status bypasses cache", async () => {
    const { db } = createRealTestDb();
    const { bucket, stored } = createMemoryR2({
      [SUMMARY_KEY]: JSON.stringify({
        epoch: 1,
        pageCount: 5,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    });
    const sent: unknown[] = [];
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example.com",
      TASK_QUEUE: {
        send: async (body: unknown) => {
          sent.push(body);
        },
      },
    } as unknown as RinEnv;

    await handleMirrorAfterApiMutation({
      request: new Request("https://blog.example.com/api/v1/admin/notifications/channels/1", {
        method: "PUT",
      }),
      env,
      pathname: "/api/v1/admin/notifications/channels/1",
      method: "PUT",
      origin: "https://blog.example.com",
      mutatedTags: [],
      affectedPaths: [],
      overflow: false,
      structuralTables: [],
      parsedBody: { name: "Mail", config: { fromName: "Renamed" } },
      response: new Response("{}", { status: 200 }),
    });
    expect(sent).toHaveLength(0);
    expect(stored.has(MIRROR_DIRTY_KEY)).toBe(false);

    // Prime isolate cache, then update R2 dirty flag externally and verify bypassCache sees it
    const first = await readMirrorStatusSnapshot(bucket, { prefix: "SITE_BUCKET" });
    expect(first.needsRebuild).toBe(false);
    stored.set(
      MIRROR_DIRTY_KEY,
      JSON.stringify({ dirty: true, updatedAt: new Date().toISOString() }),
    );
    const cached = await readMirrorStatusSnapshot(bucket, { prefix: "SITE_BUCKET" });
    expect(cached.needsRebuild).toBe(false);
    const bypassed = await readMirrorStatusSnapshot(bucket, {
      prefix: "SITE_BUCKET",
      bypassCache: true,
    });
    expect(bypassed.needsRebuild).toBe(true);

    // Admin mirror notice emits localized keys
    const staleNotices: CacheNoticeDTO[] = [];
    await collectMirrorCacheNotices({
      db,
      env,
      origin: "https://blog.example.com",
      notices: staleNotices,
    });
    expect(staleNotices).toHaveLength(1);
    expect(staleNotices[0]!.title).toBe("adminSettings.mirrorNoticeStaleTitle");
    expect(staleNotices[0]!.description).toBe("adminSettings.mirrorNoticeStaleDesc");
    expect(staleNotices[0]!.action?.label).toBe("adminSettings.mirrorRebuildNow");

    // GET /status emits Cache-Control: private, no-store
    const adminRoutes = createAdminMirrorRoutes(() => async () => ({
      ok: true,
      scope: "full",
      written: 0,
      deleted: 0,
      purged: 0,
      durationMs: 0,
      accepted: true,
    }));
    const authedApp = {
      async fetch(req: Request) {
        const { Router } = await import("@openrin/server");
        const r = new Router<Record<string, never>>();
        r.use("*", async (c, next) => {
          (c as unknown as { set: (k: string, v: unknown) => void }).set("user", {
            id: 1,
            role: "admin",
          });
          await next();
        });
        r.route("/", adminRoutes as never);
        return r.fetch(req, env as never);
      },
    };
    const statusRes = await authedApp.fetch(new Request("https://blog.example.com/status"));
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get("Cache-Control")).toBe("private, no-store");
    const statusJson = (await statusRes.json()) as { needsRebuild: boolean };
    expect(statusJson.needsRebuild).toBe(true);

    const syncRes = await authedApp.fetch(
      new Request("https://blog.example.com/sync?background=1", { method: "POST" }),
    );
    expect(syncRes.status).toBe(202);
    expect(syncRes.headers.get("X-Rin-Task-Queued")).toBe("1");
  });

  test("dedupes mirror:queue:deps against mirror:full, merges paths, and honors X-Rin-Task-Defer-Mirror", async () => {
    const { db } = createRealTestDb();
    await db
      .prepare(
        "CREATE TABLE IF NOT EXISTS page_input_deps (tag TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (tag, path))",
      )
      .run();
    await db
      .prepare("INSERT INTO page_input_deps (tag, path) VALUES (?, ?), (?, ?)")
      .bind("entry:1", "/posts/hello", "entry:2", "/posts/world")
      .run();

    const { bucket } = createMemoryR2({
      [SUMMARY_KEY]: JSON.stringify({
        epoch: 1,
        pageCount: 5,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    });
    const sent: unknown[] = [];
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example.com",
      TASK_QUEUE: {
        send: async (msg: unknown) => {
          sent.push(msg);
        },
      },
    } as unknown as RinEnv;

    const { dispatchQueueProvenance, enqueueMirrorFullDebounced } = await import(
      "../server/mirror-dispatch.ts"
    );

    // 1. First queue provenance call schedules mirror:queue:deps with mirrorTaskDeps title
    await dispatchQueueProvenance(env, "https://blog.example.com", ["entry:1"], []);
    const firstDeps = await findActiveJobByDedupeKey(db, "mirror:queue:deps");
    expect(firstDeps).not.toBeNull();
    expect(firstDeps!.title).toBe("adminSettings.mirrorTaskDeps");
    expect(firstDeps!.meta.paths).toEqual(["/posts/hello"]);

    // 2. Second queue provenance call merges paths into the existing scheduled job
    await dispatchQueueProvenance(env, "https://blog.example.com", ["entry:2"], []);
    const mergedDeps = await findActiveJobByDedupeKey(db, "mirror:queue:deps");
    expect(mergedDeps!.id).toBe(firstDeps!.id);
    expect([...(mergedDeps!.meta.paths as string[])].sort()).toEqual([
      "/posts/hello",
      "/posts/world",
    ]);

    // 3. Scheduling mirror:full cancels pending scheduled mirror:queue:deps
    await enqueueMirrorFullDebounced(env, "https://blog.example.com", "settings:theme");
    const cancelledDeps = await getJobById(db, firstDeps!.id);
    expect(cancelledDeps?.status).toBe("cancelled");
    expect(cancelledDeps?.retryable).toBe(false);
    expect(cancelledDeps?.lastError).toBe("adminTasks.errSuperseded");

    // 4. While mirror:full is scheduled, dispatchQueueProvenance skips creating mirror:queue:deps
    await dispatchQueueProvenance(env, "https://blog.example.com", ["entry:1"], []);
    expect(await findActiveJobByDedupeKey(db, "mirror:queue:deps")).toBeNull();

    // 5. handleMirrorAfterApiMutation defers non-structural writes when X-Rin-Task-Defer-Mirror: 1
    const sentBefore = sent.length;
    const deferredRes = new Response("{}", {
      status: 200,
      headers: { "X-Rin-Task-Defer-Mirror": "1" },
    });
    await handleMirrorAfterApiMutation({
      request: new Request("https://blog.example.com/api/v1/admin/entries/1", { method: "PUT" }),
      env,
      pathname: "/api/v1/admin/entries/1",
      method: "PUT",
      origin: "https://blog.example.com",
      mutatedTags: ["entry:1"],
      affectedPaths: ["/posts/hello"],
      overflow: false,
      structuralTables: [],
      parsedBody: {},
      response: deferredRes,
    });
    expect(sent.length).toBe(sentBefore);
  });

  test("handleMirrorQueueBatch acks messages gracefully when D1 quota limit is exceeded", async () => {
    const quotaErr = new Error(
      "D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.",
    );
    const fakeDb = {
      prepare: () => ({
        bind: function () {
          return this;
        },
        first: async () => ({
          id: "job-quota-1",
          type: "mirror:sync",
          plugin_id: "r2-mirror",
          status: "queued",
          generation: 1,
          meta_json: "{}",
        }),
        all: async () => ({ success: true, results: [], meta: {} }),
        run: async () => {
          throw quotaErr;
        },
      }),
      batch: async () => {
        throw quotaErr;
      },
    } as unknown as D1Database;
    const { bucket } = createMemoryR2();
    const env = {
      DB: fakeDb,
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example.com",
    } as unknown as RinEnv;

    let syncAcked = 0;
    let syncRetried = 0;
    let renderAcked = 0;
    let renderRetried = 0;
    const origErr = console.error;
    console.error = () => {};
    try {
      await handleMirrorQueueBatch(
        {
          queue: "rin-demo-tasks",
          messages: [
            {
              id: "m-sync",
              timestamp: new Date(),
              attempts: 1,
              body: {
                type: "mirror:sync",
                data: { origin: "https://blog.example.com", scope: "full", tier: "full" },
                _job: { id: "job-quota-1", generation: 1 },
              },
              ack: () => {
                syncAcked += 1;
              },
              retry: () => {
                syncRetried += 1;
              },
            },
            {
              id: "m-batch",
              timestamp: new Date(),
              attempts: 1,
              body: {
                type: "mirror:render-batch",
                data: { origin: "https://blog.example.com", jobId: "j1", paths: ["/"] },
              },
              ack: () => {
                renderAcked += 1;
              },
              retry: () => {
                renderRetried += 1;
              },
            },
          ],
          ackAll: () => {},
          retryAll: () => {},
        } as unknown as MessageBatch<unknown>,
        env,
        async () => ({ invalidated: false }),
      );
    } finally {
      console.error = origErr;
    }
    expect(syncAcked).toBe(1);
    expect(syncRetried).toBe(0);
    expect(renderAcked).toBe(1);
    expect(renderRetried).toBe(0);
  });

  test("empty-path mirror:sync acks on D1 quota error and retries on transient error during completion", async () => {
    const { bucket } = createMemoryR2();
    const runEmptySync = async (updateErr: Error) => {
      let acked = 0;
      let retried = 0;
      const fakeDb = {
        prepare: (sql: string) => ({
          bind: () => ({
            first: async () => {
              if (/FROM\s+background_jobs/i.test(sql)) {
                return {
                  id: "job-empty-1",
                  status: "queued",
                  generation: 1,
                  total: 0,
                  meta_json: "{}",
                };
              }
              return null;
            },
            all: async () => ({ success: true, results: [], meta: {} }),
            run: async () => {
              if (/UPDATE\s+background_jobs/i.test(sql)) {
                throw updateErr;
              }
              return { success: true, results: [], meta: { changes: 1 } };
            },
          }),
          first: async () => null,
          all: async () => ({ success: true, results: [], meta: {} }),
          run: async () => ({ success: true, results: [], meta: { changes: 1 } }),
        }),
        batch: async () => [],
      } as unknown as D1Database;

      const origErr = console.error;
      console.error = () => {};
      try {
        await handleMirrorQueueBatch(
          {
            queue: "rin-demo-tasks",
            messages: [
              {
                id: "m-empty",
                timestamp: new Date(),
                attempts: 1,
                body: {
                  type: "mirror:sync",
                  data: { origin: "https://blog.example.com", paths: [] },
                  _job: { id: "job-empty-1", generation: 1 },
                },
                ack: () => {
                  acked += 1;
                },
                retry: () => {
                  retried += 1;
                },
              },
            ],
            ackAll: () => {},
            retryAll: () => {},
          } as unknown as MessageBatch<unknown>,
          {
            DB: fakeDb,
            SITE_BUCKET: bucket,
            SITE_ORIGIN: "https://blog.example.com",
          } as unknown as RinEnv,
          async () => ({ invalidated: false }),
        );
      } finally {
        console.error = origErr;
      }
      return { acked, retried };
    };

    const quotaRes = await runEmptySync(new Error("D1_ERROR: daily row write limit exceeded"));
    expect(quotaRes).toEqual({ acked: 1, retried: 0 });

    const transientRes = await runEmptySync(new Error("D1_ERROR: temporary overload"));
    expect(transientRes).toEqual({ acked: 0, retried: 1 });
  });
});
