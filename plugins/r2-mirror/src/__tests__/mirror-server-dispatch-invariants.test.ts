import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { BackgroundJobDTO, CacheNoticeDTO } from "@openrin/contracts";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { Kernel } from "@openrin/plugin-kernel";
import { type RinEnv, Router } from "@openrin/server";
import { D1_SKIP_BOOKMARK_HEADER } from "@openrin/server/d1-session";
import { handleAppError } from "@openrin/server/errors";
import { PAGE_INPUT_DEPS_R2_KEY } from "@openrin/server/input-provenance";
import {
  createBackgroundJob,
  findActiveJobByDedupeKey,
  finishJob,
  getJobById,
  retryBackgroundJob,
  scheduleDebouncedBackgroundJob,
} from "@openrin/server/task-manager";
import type { WorkerAfterApiMutationContext } from "@openrin/web-host";
import * as webHost from "@openrin/web-host";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { renderPathToR2Detailed } from "../mirror/render.ts";
import {
  claimMirrorPublisher,
  finishMirrorTaskIfLive,
  isMirrorTaskSuperseded,
} from "../mirror/task-job-sync.ts";
import {
  DEPLOY_NONCE_HEADER,
  DEPLOY_NONCE_KEY,
  MANIFEST_KEY,
  MIRROR_DIRTY_KEY,
  mirrorJobPlanKey,
  SUMMARY_KEY,
} from "../mirror/types.ts";
import { collectMirrorCacheNotices, handleMirrorRunNow } from "../server/cache-notices.ts";
import * as mirrorRuntime from "../server/mirror.ts";
import {
  dispatchAffectedPathsSync,
  dispatchQueueProvenance,
  enqueueMirrorFullDebounced,
} from "../server/mirror-dispatch.ts";
import {
  handleMirrorAfterApiMutation,
  handleMirrorQueueBatch,
  registerMirrorKernelService,
  runMirrorFullSync,
} from "../server/mirror-hooks.ts";
import { mergeMirrorIntent } from "../server/mirror-intent.ts";
import { createAdminMirrorRoutes, createPublicMirrorRoutes } from "../server/routes.ts";

const ORIGIN = "https://blog.example.com";
const QUOTA_ERR = new Error(
  "D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.",
);
const NONCE_A = "a".repeat(64);
const NONCE_B = "b".repeat(64);

const activeSpies: Array<{ mockRestore(): void }> = [];
const openSqlite: Database[] = [];

function useSpy<T extends object, K extends keyof T>(obj: T, key: K) {
  const s = spyOn(obj, key);
  activeSpies.push(s);
  return s;
}

afterEach(() => {
  while (activeSpies.length > 0) {
    activeSpies.pop()?.mockRestore();
  }
  while (openSqlite.length > 0) {
    try {
      openSqlite.pop()?.close();
    } catch {
      // already closed
    }
  }
});

function createRealTestDb(options?: { withDepsTable?: boolean }) {
  const sqlite = new Database(":memory:");
  openSqlite.push(sqlite);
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
  if (options?.withDepsTable !== false) {
    sqlite.exec(
      "CREATE TABLE IF NOT EXISTS page_input_deps (tag TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (tag, path))",
    );
  }
  return { sqlite, db: createSqliteD1Mock(sqlite) as unknown as D1Database };
}

function createMemoryR2(initial?: Record<string, string>, operations?: string[]) {
  const stored = new Map<string, string>(Object.entries(initial ?? {}));
  const bucket = {
    get: async (key: string) => {
      const val = stored.get(key);
      return val !== undefined ? { text: async () => val } : null;
    },
    put: async (key: string, val: unknown) => {
      operations?.push(`put:${key}`);
      stored.set(key, typeof val === "string" ? val : String(val));
    },
    delete: async (key: string) => {
      operations?.push(`delete:${key}`);
      stored.delete(key);
    },
    head: async (key: string) => {
      operations?.push(`head:${key}`);
      const val = stored.get(key);
      return val === undefined ? null : ({ key, size: val.length } as unknown as R2Object);
    },
    list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
  } as unknown as R2Bucket;
  return { bucket, stored };
}

interface SentMessage {
  body: unknown;
  options?: { delaySeconds?: number };
}

function createHarness(options?: {
  withDb?: boolean;
  withMirror?: boolean;
  withQueue?: boolean;
  withDepsTable?: boolean;
  initialR2?: Record<string, string>;
  sendImpl?: (body: unknown, options?: { delaySeconds?: number }) => Promise<void>;
  siteOrigin?: string;
}) {
  const { sqlite, db } = createRealTestDb({ withDepsTable: options?.withDepsTable });
  const operations: string[] = [];
  const { bucket, stored } = createMemoryR2(options?.initialR2, operations);
  const sent: SentMessage[] = [];
  const env = {
    ...(options?.withDb === false ? {} : { DB: db }),
    ...(options?.withMirror === false ? {} : { SITE_BUCKET: bucket }),
    ...(options?.withQueue === false
      ? {}
      : {
          TASK_QUEUE: {
            send: async (body: unknown, sendOptions?: { delaySeconds?: number }) => {
              sent.push({ body, options: sendOptions });
              operations.push("queue:send");
              await options?.sendImpl?.(body, sendOptions);
            },
          },
        }),
    SITE_ORIGIN: options?.siteOrigin ?? ORIGIN,
  } as unknown as RinEnv;
  return { sqlite, db, bucket, stored, env, sent, operations };
}

type MirrorMessageBody = {
  type?: string;
  data?: Record<string, unknown>;
  _job?: { id?: string; generation?: number; managed?: boolean };
};

function bodyOf(msg: SentMessage): MirrorMessageBody {
  return msg.body as MirrorMessageBody;
}

function jobCount(sqlite: Database, dedupeKey?: string): number {
  const row = dedupeKey
    ? (sqlite
        .prepare("SELECT COUNT(*) AS cnt FROM background_jobs WHERE dedupe_key = ?")
        .get(dedupeKey) as { cnt: number })
    : (sqlite.prepare("SELECT COUNT(*) AS cnt FROM background_jobs").get() as { cnt: number });
  return row.cnt;
}

function readJobRow(sqlite: Database, id: string) {
  return sqlite
    .prepare("SELECT status, last_error, meta_json FROM background_jobs WHERE id = ?")
    .get(id) as { status: string; last_error: string | null; meta_json: string } | null;
}

function seedDepsIndex(sqlite: Database, pairs: Array<[string, string]>) {
  const stmt = sqlite.prepare("INSERT OR IGNORE INTO page_input_deps (tag, path) VALUES (?, ?)");
  for (const [tag, path] of pairs) stmt.run(tag, path);
}

function makeJob(overrides: Partial<BackgroundJobDTO> = {}): BackgroundJobDTO {
  return {
    id: "job-1",
    type: "mirror:sync",
    pluginId: "r2-mirror",
    title: "Mirror sync",
    status: "scheduled",
    phase: "",
    permission: "site:manage",
    createdBy: null,
    dedupeKey: "mirror:deps",
    generation: 1,
    total: 1,
    completed: 0,
    skipped: 0,
    failed: 0,
    retryable: true,
    meta: {},
    errors: [],
    lastError: null,
    cacheScope: null,
    runAfter: new Date(Date.now() + 60_000).toISOString(),
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeQueueMessage(body: unknown, attempts = 1) {
  const state = { acked: 0, retried: 0 };
  const msg = {
    id: crypto.randomUUID(),
    timestamp: new Date(),
    attempts,
    body,
    ack: () => {
      state.acked += 1;
    },
    retry: () => {
      state.retried += 1;
    },
  } as unknown as Message<unknown>;
  return { msg, state };
}

function makeBatch(messages: Message<unknown>[]): MessageBatch<unknown> {
  return {
    queue: "rin-test-tasks",
    messages,
    ackAll() {},
    retryAll() {},
  } as unknown as MessageBatch<unknown>;
}

function callAfterMutation(
  env: RinEnv,
  overrides: Partial<Omit<WorkerAfterApiMutationContext, "env">> = {},
): Promise<Response> {
  const pathname = overrides.pathname ?? "/api/v1/admin/entries/1";
  const method = overrides.method ?? "PUT";
  return handleMirrorAfterApiMutation({
    request: new Request(`${ORIGIN}${pathname}`, { method }),
    env,
    pathname,
    method,
    origin: overrides.origin ?? ORIGIN,
    mutatedTags: overrides.mutatedTags ?? [],
    affectedPaths: overrides.affectedPaths ?? [],
    overflow: overrides.overflow ?? false,
    structuralTables: overrides.structuralTables ?? [],
    parsedBody: overrides.parsedBody ?? null,
    response: overrides.response ?? new Response("{}", { status: 200 }),
  });
}

function makeImmutableResponse(
  bodyText = "immutable-body",
  init: { status?: number; statusText?: string } = {},
): Response {
  const base = new Response(bodyText, {
    status: init.status ?? 200,
    statusText: init.statusText ?? "OK",
    headers: { "x-existing": "keep" },
  });
  const immutable = new Proxy(base.headers, {
    get(target, prop) {
      if (prop === "set") {
        return () => {
          throw new TypeError("response headers are immutable");
        };
      }
      const val = Reflect.get(target, prop, target);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  Object.defineProperty(base, "headers", { get: () => immutable });
  return base;
}

function fetchAdminRoutes(
  subApp: ReturnType<typeof createAdminMirrorRoutes>,
  env: RinEnv,
  path: string,
  init?: RequestInit,
  user: unknown = { id: 1, role: "admin" },
) {
  const root = new Router();
  root.onError(handleAppError);
  root.use("*", async (c, next) => {
    if (user) {
      (c as unknown as { set: (k: string, v: unknown) => void }).set("user", user);
    }
    await next();
  });
  root.route("/", subApp as never);
  return root.fetch(new Request(`${ORIGIN}${path}`, init), env as never);
}

function setSiteInitialized(sqlite: Database, initialized = true) {
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES ('site.initialized', ?, 0)",
    )
    .run(JSON.stringify(initialized));
}

function summaryR2(extra?: Record<string, string>): Record<string, string> {
  return {
    [SUMMARY_KEY]: JSON.stringify({
      epoch: 9,
      pageCount: 7,
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
    ...extra,
  };
}

describe("Track 1: Spec & Invariants", () => {
  describe("enqueueMirrorFullDebounced", () => {
    test("returns false without mirror bucket or without task queue and creates no jobs", async () => {
      const noMirror = createHarness({ withMirror: false });
      expect(await enqueueMirrorFullDebounced(noMirror.env, ORIGIN, "test")).toBe(false);
      expect(noMirror.sent).toHaveLength(0);
      expect(jobCount(noMirror.sqlite)).toBe(0);

      const noQueue = createHarness({ withQueue: false });
      expect(await enqueueMirrorFullDebounced(noQueue.env, ORIGIN, "test")).toBe(false);
      expect(jobCount(noQueue.sqlite)).toBe(0);
    });

    test("immediate mode cancels pending deps jobs, creates a queued bgJob, and sends without delay", async () => {
      const h = createHarness();
      const depsJob = (
        await scheduleDebouncedBackgroundJob(h.db, h.env, {
          type: "mirror:sync",
          data: { origin: ORIGIN, scope: "deps", paths: ["/a"] },
          dedupeKey: "mirror:deps",
          delaySeconds: 5,
        })
      ).job!;
      const queueDepsJob = (
        await scheduleDebouncedBackgroundJob(h.db, h.env, {
          type: "mirror:sync",
          data: { origin: ORIGIN, scope: "deps", paths: ["/b"] },
          dedupeKey: "mirror:queue:deps",
          delaySeconds: 15,
        })
      ).job!;
      h.sent.length = 0;

      const ok = await enqueueMirrorFullDebounced(h.env, ORIGIN, "site:theme", {
        immediate: true,
        pathname: "/api/v1/admin/theme",
        method: "PATCH",
        d1Bookmark: "bookmark-123",
      });
      expect(ok).toBe(true);

      expect((await getJobById(h.db, depsJob.id))?.status).toBe("cancelled");
      expect((await getJobById(h.db, queueDepsJob.id))?.status).toBe("cancelled");
      expect((await getJobById(h.db, depsJob.id))?.lastError).toBe("adminTasks.errSuperseded");

      const activeFull = await findActiveJobByDedupeKey(h.db, "mirror:full");
      expect(activeFull).not.toBeNull();
      expect(activeFull!.status).toBe("queued");
      expect(activeFull!.title).toBe("adminSettings.mirrorTaskFull");
      expect(activeFull!.meta.reason).toBe("site:theme");

      expect(h.sent).toHaveLength(1);
      const sentMsg = bodyOf(h.sent[0]!);
      expect(sentMsg.type).toBe("mirror:sync");
      expect(sentMsg.data).toMatchObject({
        origin: ORIGIN,
        scope: "full",
        tier: "full",
        pathname: "/api/v1/admin/theme",
        method: "PATCH",
        d1Bookmark: "bookmark-123",
      });
      expect(sentMsg._job).toEqual({
        id: activeFull!.id,
        generation: activeFull!.generation,
        managed: true,
      });
      expect(h.sent[0]!.options).toBeUndefined();

      const dirty = JSON.parse(h.stored.get(MIRROR_DIRTY_KEY)!);
      expect(dirty.dirty).toBe(true);
      expect(dirty.reason).toBe("site:theme");
    });

    test("immediate supersedeActive=false returns false when an active job exists and leaves it intact", async () => {
      const h = createHarness();
      const existing = await createBackgroundJob(h.db, {
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskFull",
        dedupeKey: "mirror:full",
        status: "queued",
        total: 1,
      });

      const ok = await enqueueMirrorFullDebounced(h.env, ORIGIN, "second", {
        immediate: true,
        supersedeActive: false,
      });
      expect(ok).toBe(false);
      expect(h.sent).toHaveLength(0);
      expect((await getJobById(h.db, existing!.id))?.status).toBe("queued");
      expect((await findActiveJobByDedupeKey(h.db, "mirror:full"))!.id).toBe(existing!.id);
    });

    test("immediate default supersede cancels a previous active mirror:full", async () => {
      const h = createHarness();
      const existing = await createBackgroundJob(h.db, {
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskFull",
        dedupeKey: "mirror:full",
        status: "queued",
        total: 1,
      });

      expect(await enqueueMirrorFullDebounced(h.env, ORIGIN, "replace", { immediate: true })).toBe(
        true,
      );
      expect((await getJobById(h.db, existing!.id))?.status).toBe("cancelled");
      const active = await findActiveJobByDedupeKey(h.db, "mirror:full");
      expect(active!.id).not.toBe(existing!.id);
      expect(active!.status).toBe("queued");
      expect(h.sent).toHaveLength(1);
      expect(bodyOf(h.sent[0]!)._job?.id).toBe(active!.id);
    });

    test("immediate mode marks bgJob failed when queue send throws", async () => {
      const h = createHarness({
        sendImpl: async () => {
          throw new Error("queue send failed");
        },
      });
      await expect(
        enqueueMirrorFullDebounced(h.env, ORIGIN, "setup", { immediate: true }),
      ).rejects.toThrow("queue send failed");

      expect(jobCount(h.sqlite)).toBe(1);
      const active = await findActiveJobByDedupeKey(h.db, "mirror:full");
      expect(active).toBeNull();
      const row = h.sqlite
        .prepare(
          "SELECT status, last_error FROM background_jobs WHERE dedupe_key IS NULL AND type = 'mirror:sync'",
        )
        .get() as { status: string; last_error: string };
      expect(row.status).toBe("failed");
      expect(row.last_error).toBe("queue send failed");
    });

    test("debounced mode schedules mirror:full with delaySeconds 20 and cancels deps", async () => {
      const h = createHarness();
      const depsJob = (
        await scheduleDebouncedBackgroundJob(h.db, h.env, {
          type: "mirror:sync",
          data: { origin: ORIGIN, scope: "deps", paths: ["/a"] },
          dedupeKey: "mirror:deps",
          delaySeconds: 5,
        })
      ).job!;
      h.sent.length = 0;

      expect(await enqueueMirrorFullDebounced(h.env, ORIGIN, "settings:theme")).toBe(true);
      expect((await getJobById(h.db, depsJob.id))?.status).toBe("cancelled");

      const full = await findActiveJobByDedupeKey(h.db, "mirror:full");
      expect(full).not.toBeNull();
      expect(full!.status).toBe("scheduled");
      expect(full!.runAfter).toBeTruthy();
      expect(full!.meta.reason).toBe("settings:theme");

      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.options?.delaySeconds).toBe(20);
      expect(bodyOf(h.sent[0]!).data?.scope).toBe("full");
      expect(bodyOf(h.sent[0]!)._job?.id).toBe(full!.id);
    });

    test("no-DB mode sends mirror:sync directly without _job envelope", async () => {
      const debounced = createHarness({ withDb: false });
      expect(await enqueueMirrorFullDebounced(debounced.env, ORIGIN, "no-db")).toBe(true);
      expect(debounced.sent).toHaveLength(1);
      expect(debounced.sent[0]!.options).toBeUndefined();
      expect(bodyOf(debounced.sent[0]!).type).toBe("mirror:sync");
      expect(bodyOf(debounced.sent[0]!).data?.scope).toBe("full");
      expect("_job" in (debounced.sent[0]!.body as Record<string, unknown>)).toBe(false);

      const immediate = createHarness({ withDb: false });
      expect(
        await enqueueMirrorFullDebounced(immediate.env, ORIGIN, "no-db", { immediate: true }),
      ).toBe(true);
      expect(immediate.sent).toHaveLength(1);
      expect("_job" in (immediate.sent[0]!.body as Record<string, unknown>)).toBe(false);
    });
  });

  describe("dispatchAffectedPathsSync", () => {
    test("returns false when queue missing or paths empty after filtering blanks", async () => {
      const noQueue = createHarness({ withQueue: false });
      expect(await dispatchAffectedPathsSync(noQueue.env, ORIGIN, ["/a"])).toBe(false);

      const h = createHarness();
      expect(await dispatchAffectedPathsSync(h.env, ORIGIN, [])).toBe(false);
      expect(await dispatchAffectedPathsSync(h.env, ORIGIN, ["", ""])).toBe(false);
      expect(h.sent).toHaveLength(0);
      expect(jobCount(h.sqlite)).toBe(0);
    });

    test("dedupes and filters blank paths into a scheduled mirror:deps job", async () => {
      const h = createHarness();
      const ok = await dispatchAffectedPathsSync(h.env, ORIGIN, ["/a", "", "/b", "/a", "/b"], {
        pathname: "/api/v1/admin/entries/1",
        method: "PATCH",
        d1Bookmark: "bm-9",
      });
      expect(ok).toBe(true);

      const job = await findActiveJobByDedupeKey(h.db, "mirror:deps");
      expect(job).not.toBeNull();
      expect(job!.status).toBe("scheduled");
      expect(job!.title).toBe("adminSettings.mirrorTaskEntryHot");
      expect(job!.meta.paths).toEqual(["/a", "/b"]);

      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.options?.delaySeconds).toBe(5);
      const data = bodyOf(h.sent[0]!).data;
      expect(data).toMatchObject({
        scope: "deps",
        tier: "hot",
        paths: ["/a", "/b"],
        pathname: "/api/v1/admin/entries/1",
        method: "PATCH",
        d1Bookmark: "bm-9",
      });
      expect(bodyOf(h.sent[0]!)._job?.id).toBe(job!.id);
    });

    test("suppresses dispatch when mirror:full is scheduled or queued", async () => {
      const h = createHarness();
      await createBackgroundJob(h.db, {
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskFull",
        dedupeKey: "mirror:full",
        status: "scheduled",
        total: 1,
        runAfter: new Date(Date.now() + 60_000).toISOString(),
      });

      await dispatchAffectedPathsSync(h.env, ORIGIN, ["/a"]);
      expect(h.sent).toHaveLength(0);
      expect(await findActiveJobByDedupeKey(h.db, "mirror:deps")).toBeNull();

      h.sqlite
        .prepare("UPDATE background_jobs SET status = 'queued' WHERE dedupe_key = 'mirror:full'")
        .run();
      await dispatchAffectedPathsSync(h.env, ORIGIN, ["/b"]);
      expect(h.sent).toHaveLength(0);
      expect(await findActiveJobByDedupeKey(h.db, "mirror:deps")).toBeNull();
    });

    test("merges paths with an existing scheduled mirror:deps job without duplicating rows", async () => {
      const h = createHarness();
      await dispatchAffectedPathsSync(h.env, ORIGIN, ["/p1", "/p2"]);
      const first = await findActiveJobByDedupeKey(h.db, "mirror:deps");

      await dispatchAffectedPathsSync(h.env, ORIGIN, ["/p2", "/p3"]);
      const second = await findActiveJobByDedupeKey(h.db, "mirror:deps");
      expect(second!.id).toBe(first!.id);
      expect(second!.generation).toBe(first!.generation + 1);
      expect(second!.meta.paths).toEqual(["/p1", "/p2", "/p3"]);
      expect(jobCount(h.sqlite, "mirror:deps")).toBe(1);
      expect(h.sent).toHaveLength(2);
      expect(bodyOf(h.sent[1]!).data?.paths).toEqual(["/p1", "/p2", "/p3"]);
    });

    test("no-DB mode sends directly with deduped paths and no _job envelope", async () => {
      const h = createHarness({ withDb: false });
      expect(
        await dispatchAffectedPathsSync(h.env, ORIGIN, ["/x", "/x", ""], { d1Bookmark: "bm" }),
      ).toBe(true);
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.options).toBeUndefined();
      expect(bodyOf(h.sent[0]!).data).toMatchObject({
        scope: "deps",
        paths: ["/x"],
        d1Bookmark: "bm",
      });
      expect("_job" in (h.sent[0]!.body as Record<string, unknown>)).toBe(false);
    });
  });

  describe("dispatchQueueProvenance", () => {
    test("structuralTables escalates to mirror:full even without DB", async () => {
      const h = createHarness();
      await dispatchQueueProvenance(h.env, ORIGIN, ["entry:1"], ["site_settings", "themes"]);
      const full = await findActiveJobByDedupeKey(h.db, "mirror:full");
      expect(full).not.toBeNull();
      expect(full!.status).toBe("scheduled");
      expect(full!.meta.reason).toBe("queue:site_settings,themes");
      expect(await findActiveJobByDedupeKey(h.db, "mirror:deps")).toBeNull();
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.options?.delaySeconds).toBe(20);
      expect(bodyOf(h.sent[0]!).data?.scope).toBe("full");

      const noDb = createHarness({ withDb: false });
      await dispatchQueueProvenance(noDb.env, ORIGIN, [], ["site_settings"]);
      expect(noDb.sent).toHaveLength(1);
      expect(bodyOf(noDb.sent[0]!).data?.scope).toBe("full");
    });

    test("empty tags or missing DB is a no-op", async () => {
      const h = createHarness();
      await dispatchQueueProvenance(h.env, ORIGIN, [], []);
      expect(h.sent).toHaveLength(0);
      expect(jobCount(h.sqlite)).toBe(0);

      const noDb = createHarness({ withDb: false });
      await dispatchQueueProvenance(noDb.env, ORIGIN, ["entry:1"], []);
      expect(noDb.sent).toHaveLength(0);
    });

    test("lookup overflow escalates to mirror:full instead of mirror:queue:deps", async () => {
      const h = createHarness();
      const insert = h.sqlite.prepare("INSERT INTO page_input_deps (tag, path) VALUES (?, ?)");
      for (let i = 0; i < 201; i += 1) {
        insert.run("tag:hot", `/p/${i}`);
      }

      await dispatchQueueProvenance(h.env, ORIGIN, ["tag:hot"], []);
      const full = await findActiveJobByDedupeKey(h.db, "mirror:full");
      expect(full).not.toBeNull();
      expect(full!.status).toBe("scheduled");
      expect(full!.meta.reason).toBe("queue:overflow");
      expect(await findActiveJobByDedupeKey(h.db, "mirror:deps")).toBeNull();
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.options?.delaySeconds).toBe(20);
      expect(bodyOf(h.sent[0]!).data?.scope).toBe("full");
    });

    test("lookup paths schedule mirror:deps and merge subsequent paths", async () => {
      const h = createHarness();
      seedDepsIndex(h.sqlite, [
        ["entry:1", "/posts/a"],
        ["entry:1", "/posts/b"],
        ["entry:2", "/posts/c"],
      ]);

      await dispatchQueueProvenance(h.env, ORIGIN, ["entry:1"], []);
      const first = await findActiveJobByDedupeKey(h.db, "mirror:deps");
      expect(first).not.toBeNull();
      expect(first!.status).toBe("scheduled");
      expect(first!.title).toBe("adminSettings.mirrorTaskDeps");
      expect([...(first!.meta.paths as string[])].sort()).toEqual(["/posts/a", "/posts/b"]);
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.options?.delaySeconds).toBe(15);
      expect(bodyOf(h.sent[0]!).data).toMatchObject({
        scope: "deps",
        pathname: "/api/v1/admin/queue",
        method: "POST",
      });

      await dispatchQueueProvenance(h.env, ORIGIN, ["entry:2"], []);
      const merged = await findActiveJobByDedupeKey(h.db, "mirror:deps");
      expect(merged!.id).toBe(first!.id);
      expect([...(merged!.meta.paths as string[])].sort()).toEqual([
        "/posts/a",
        "/posts/b",
        "/posts/c",
      ]);
      expect(jobCount(h.sqlite, "mirror:deps")).toBe(1);
    });

    test("lookup paths are suppressed when mirror:full is scheduled or queued", async () => {
      for (const status of ["scheduled", "queued"] as const) {
        const h = createHarness();
        seedDepsIndex(h.sqlite, [["entry:1", "/posts/a"]]);
        await createBackgroundJob(h.db, {
          type: "mirror:sync",
          pluginId: "r2-mirror",
          title: "adminSettings.mirrorTaskFull",
          dedupeKey: "mirror:full",
          status,
          total: 1,
          runAfter: status === "scheduled" ? new Date(Date.now() + 60_000).toISOString() : null,
        });

        await dispatchQueueProvenance(h.env, ORIGIN, ["entry:1"], []);
        expect(h.sent).toHaveLength(0);
        expect(await findActiveJobByDedupeKey(h.db, "mirror:deps")).toBeNull();
      }
    });
  });

  describe("handleMirrorAfterApiMutation", () => {
    test("skips when no mirror bucket or pathname is /api/v1/admin/mirror/sync", async () => {
      const noMirror = createHarness({ withMirror: false });
      const res1 = new Response("{}", { status: 200 });
      const out1 = await callAfterMutation(noMirror.env, {
        response: res1,
        affectedPaths: ["/a"],
      });
      expect(out1).toBe(res1);
      expect(out1.headers.get("X-Rin-Task-Queued")).toBeNull();
      expect(noMirror.sent).toHaveLength(0);

      const h = createHarness();
      const res2 = new Response("{}", { status: 200 });
      const out2 = await callAfterMutation(h.env, {
        pathname: "/api/v1/admin/mirror/sync",
        response: res2,
        affectedPaths: ["/a"],
        overflow: true,
      });
      expect(out2).toBe(res2);
      expect(out2.headers.get("X-Rin-Task-Queued")).toBeNull();
      expect(h.sent).toHaveLength(0);
      expect(jobCount(h.sqlite)).toBe(0);
    });

    test("respects X-Rin-Task-Defer-Mirror=1 unless overflow or structuralTables non-empty", async () => {
      const deferRes = () =>
        new Response("{}", { status: 200, headers: { "X-Rin-Task-Defer-Mirror": "1" } });

      const skipped = createHarness();
      const deferInput = deferRes();
      const outSkip = await callAfterMutation(skipped.env, {
        response: deferInput,
        affectedPaths: ["/a"],
      });
      expect(outSkip).toBe(deferInput);
      expect(outSkip.headers.get("X-Rin-Task-Queued")).toBeNull();
      expect(skipped.sent).toHaveLength(0);
      expect(await findActiveJobByDedupeKey(skipped.db, "mirror:deps")).toBeNull();

      const overflowH = createHarness();
      const outOverflow = await callAfterMutation(overflowH.env, {
        response: deferRes(),
        affectedPaths: ["/a"],
        overflow: true,
      });
      expect(outOverflow.headers.get("X-Rin-Task-Queued")).toBe("1");
      expect((await findActiveJobByDedupeKey(overflowH.db, "mirror:full"))?.status).toBe(
        "scheduled",
      );

      const structH = createHarness();
      const outStruct = await callAfterMutation(structH.env, {
        response: deferRes(),
        structuralTables: ["site_settings"],
      });
      expect(outStruct.headers.get("X-Rin-Task-Queued")).toBe("1");
      expect((await findActiveJobByDedupeKey(structH.db, "mirror:full"))?.status).toBe("scheduled");
    });

    test("/api/v1/setup triggers immediate full sync and sets X-Rin-Task-Queued=1", async () => {
      const h = createHarness();
      const res = await callAfterMutation(h.env, {
        pathname: "/api/v1/setup",
        method: "POST",
        response: new Response("{}", { status: 201, headers: { "X-D1-Bookmark": "bm-setup" } }),
      });
      expect(res.headers.get("X-Rin-Task-Queued")).toBe("1");

      const full = await findActiveJobByDedupeKey(h.db, "mirror:full");
      expect(full).not.toBeNull();
      expect(full!.status).toBe("queued");
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.options).toBeUndefined();
      expect(bodyOf(h.sent[0]!).data).toMatchObject({
        scope: "full",
        tier: "full",
        pathname: "/api/v1/setup",
        method: "POST",
        d1Bookmark: "bm-setup",
      });
      expect(bodyOf(h.sent[0]!)._job?.id).toBe(full!.id);
    });

    test("initialized route changes survive compile deferral and run-now without hits", async () => {
      const h = createHarness({
        initialR2: {
          [MANIFEST_KEY]: JSON.stringify({ epoch: 1, keys: ["index.html"] }),
          [PAGE_INPUT_DEPS_R2_KEY]: JSON.stringify({ byPath: { "/": ["entries:list"] } }),
        },
      });
      await callAfterMutation(h.env, {
        structuralTables: ["entry_tags"],
        response: new Response("{}", { headers: { "X-Rin-Task-Defer-Mirror": "1" } }),
      });
      const job = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
      expect(job.meta).toMatchObject({
        scope: "deps",
        paths: [],
        structuralTables: ["entry_tags"],
      });
      await handleMirrorRunNow({ env: h.env, origin: ORIGIN, job });
      expect(bodyOf(h.sent.at(-1)!).data).toMatchObject({
        scope: "deps",
        paths: [],
        structuralTables: ["entry_tags"],
      });
    });

    test("overflow or structuralTables triggers debounced full sync without mirror:deps", async () => {
      const overflowH = createHarness();
      const resOverflow = await callAfterMutation(overflowH.env, {
        overflow: true,
        affectedPaths: ["/a"],
      });
      expect(resOverflow.headers.get("X-Rin-Task-Queued")).toBe("1");
      expect((await findActiveJobByDedupeKey(overflowH.db, "mirror:full"))?.status).toBe(
        "scheduled",
      );
      expect(overflowH.sent[0]!.options?.delaySeconds).toBe(20);
      expect(await findActiveJobByDedupeKey(overflowH.db, "mirror:deps")).toBeNull();

      const structH = createHarness();
      const resStruct = await callAfterMutation(structH.env, {
        structuralTables: ["entries", "entry_translations"],
      });
      expect(resStruct.headers.get("X-Rin-Task-Queued")).toBe("1");
      const full = await findActiveJobByDedupeKey(structH.db, "mirror:full");
      expect(full?.status).toBe("scheduled");
      expect(full?.meta.reason).toBe("entries,entry_translations");
      expect(structH.sent[0]!.options?.delaySeconds).toBe(20);
    });

    test("affectedPaths dispatches deps sync, handles immutable headers, and omits header when not queued", async () => {
      const h = createHarness();
      const mutableRes = new Response("{}", { status: 200 });
      const outMutable = await callAfterMutation(h.env, {
        affectedPaths: ["/p1", "/p1", ""],
        response: mutableRes,
      });
      expect(outMutable).toBe(mutableRes);
      expect(outMutable.headers.get("X-Rin-Task-Queued")).toBe("1");
      const deps = await findActiveJobByDedupeKey(h.db, "mirror:deps");
      expect(deps?.meta.paths).toEqual(["/p1"]);

      const h2 = createHarness();
      const immutableRes = makeImmutableResponse("immutable-body", {
        status: 201,
        statusText: "Created Custom",
      });
      const outImmutable = await callAfterMutation(h2.env, {
        affectedPaths: ["/p2"],
        response: immutableRes,
      });
      expect(outImmutable).not.toBe(immutableRes);
      expect(outImmutable.status).toBe(201);
      expect(outImmutable.statusText).toBe("Created Custom");
      expect(outImmutable.headers.get("X-Rin-Task-Queued")).toBe("1");
      expect(outImmutable.headers.get("x-existing")).toBe("keep");
      expect(await outImmutable.text()).toBe("immutable-body");

      // Enqueue rejection preserves original response without X-Rin-Task-Queued
      useSpy(console, "warn").mockImplementation(() => {});
      const hFail = createHarness({
        sendImpl: async () => {
          throw new Error("queue unavailable");
        },
      });
      const failRes = new Response('{"saved":true}', { status: 200 });
      const outFail = await callAfterMutation(hFail.env, {
        affectedPaths: ["/p3"],
        response: failRes,
      });
      expect(outFail).toBe(failRes);
      expect(outFail.headers.get("X-Rin-Task-Queued")).toBeNull();

      const h3 = createHarness();
      const blankRes = new Response("{}", { status: 200 });
      const outBlank = await callAfterMutation(h3.env, {
        affectedPaths: [""],
        response: blankRes,
      });
      expect(outBlank).toBe(blankRes);
      expect(outBlank.headers.get("X-Rin-Task-Queued")).toBeNull();
      expect(h3.sent).toHaveLength(0);
    });
  });

  describe("handleMirrorQueueBatch", () => {
    test("routes mirror:sync, render-batch, finalize, and otherMessages to the right handlers", async () => {
      const h = createHarness();
      const dispatchSpy = useSpy(mirrorRuntime, "dispatchMirrorSyncChunked").mockResolvedValue({
        queued: false,
        total: 1,
        written: 1,
        deleted: 0,
        purged: 0,
        durationMs: 1,
      } as unknown as Awaited<ReturnType<typeof mirrorRuntime.dispatchMirrorSyncChunked>>);
      const renderSpy = useSpy(mirrorRuntime, "processMirrorRenderBatch").mockResolvedValue(
        undefined,
      );
      const finalizeSpy = useSpy(mirrorRuntime, "processMirrorFinalize").mockResolvedValue(
        undefined,
      );

      const sync = makeQueueMessage({
        type: "mirror:sync",
        data: { origin: ORIGIN, scope: "deps", paths: ["/p"] },
      });
      const render = makeQueueMessage({
        type: "mirror:render-batch",
        data: {
          origin: ORIGIN,
          jobId: "render-job-1",
          paths: ["/p"],
          chunkIndex: 0,
          totalChunks: 1,
        },
      });
      const finalize = makeQueueMessage({
        type: "mirror:finalize",
        data: { origin: ORIGIN, jobId: "render-job-1" },
      });
      const other = makeQueueMessage({ type: "friend-circle:sync", data: { sourceId: 3 } });

      const runDefaultCalls: Message<unknown>[][] = [];
      await handleMirrorQueueBatch(
        makeBatch([sync.msg, render.msg, finalize.msg, other.msg]),
        h.env,
        async (messages) => {
          runDefaultCalls.push(messages);
          return { invalidated: false };
        },
      );

      expect(runDefaultCalls).toHaveLength(1);
      expect(runDefaultCalls[0]).toEqual([other.msg]);

      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(dispatchSpy.mock.calls[0]?.[1]).toBe(ORIGIN);
      expect(dispatchSpy.mock.calls[0]?.[2]).toEqual({ scope: "deps", paths: ["/p"] });

      expect(renderSpy).toHaveBeenCalledTimes(1);
      expect(renderSpy.mock.calls[0]?.[1]).toMatchObject({ jobId: "render-job-1", origin: ORIGIN });
      expect(finalizeSpy).toHaveBeenCalledTimes(1);
      expect(finalizeSpy.mock.calls[0]?.[1]).toMatchObject({ jobId: "render-job-1" });

      for (const m of [sync, render, finalize]) {
        expect(m.state).toEqual({ acked: 1, retried: 0 });
      }
    });

    test("acks invalid or missing origin/jobId batch messages without processing them", async () => {
      const h = createHarness({ siteOrigin: "" });
      const renderSpy = useSpy(mirrorRuntime, "processMirrorRenderBatch").mockResolvedValue(
        undefined,
      );
      const finalizeSpy = useSpy(mirrorRuntime, "processMirrorFinalize").mockResolvedValue(
        undefined,
      );

      const cases = [
        makeQueueMessage({ type: "mirror:render-batch", data: { origin: "", jobId: "j1" } }),
        makeQueueMessage({ type: "mirror:render-batch", data: { origin: ORIGIN } }),
        makeQueueMessage({ type: "mirror:finalize", data: { origin: "   ", jobId: "j2" } }),
        makeQueueMessage({ type: "mirror:finalize", data: { origin: ORIGIN, jobId: "" } }),
      ];
      await handleMirrorQueueBatch(makeBatch(cases.map((c) => c.msg)), h.env, async () => ({
        invalidated: false,
      }));
      for (const c of cases) {
        expect(c.state).toEqual({ acked: 1, retried: 0 });
      }
      expect(renderSpy).not.toHaveBeenCalled();
      expect(finalizeSpy).not.toHaveBeenCalled();

      (h.env as unknown as Record<string, unknown>).SITE_ORIGIN = ORIGIN;
      const fallbackOrigin = makeQueueMessage({
        type: "mirror:finalize",
        data: { jobId: "fallback-job" },
      });
      await handleMirrorQueueBatch(makeBatch([fallbackOrigin.msg]), h.env, async () => ({
        invalidated: false,
      }));
      expect(finalizeSpy).toHaveBeenCalledTimes(1);
      expect(finalizeSpy.mock.calls[0]?.[1]).toMatchObject({
        jobId: "fallback-job",
        origin: ORIGIN,
      });
      expect(fallbackOrigin.state).toEqual({ acked: 1, retried: 0 });
    });

    test("drops D1 quota errors with ack() and retries non-quota errors", async () => {
      useSpy(console, "error").mockImplementation(() => {});
      const h = createHarness();
      useSpy(mirrorRuntime, "processMirrorRenderBatch").mockImplementation(async (_env, data) => {
        if (data.jobId === "quota-render") throw QUOTA_ERR;
        throw new Error("transient render error");
      });
      useSpy(mirrorRuntime, "processMirrorFinalize").mockImplementation(async (_env, data) => {
        if (data.jobId === "quota-finalize") throw QUOTA_ERR;
        throw new Error("transient finalize error");
      });
      useSpy(mirrorRuntime, "dispatchMirrorSyncChunked").mockImplementation(
        async (_env, origin) => {
          if (origin === "https://quota.example.com") throw QUOTA_ERR;
          throw new Error("temporary mirror sync failure");
        },
      );

      const quotaRender = makeQueueMessage({
        type: "mirror:render-batch",
        data: { origin: ORIGIN, jobId: "quota-render" },
      });
      const retryRender = makeQueueMessage({
        type: "mirror:render-batch",
        data: { origin: ORIGIN, jobId: "retry-render" },
      });
      const quotaFinalize = makeQueueMessage({
        type: "mirror:finalize",
        data: { origin: ORIGIN, jobId: "quota-finalize" },
      });
      const retryFinalize = makeQueueMessage({
        type: "mirror:finalize",
        data: { origin: ORIGIN, jobId: "retry-finalize" },
      });
      const quotaSync = makeQueueMessage({
        type: "mirror:sync",
        data: { origin: "https://quota.example.com", scope: "deps", paths: ["/q"] },
      });
      const retrySync = makeQueueMessage({
        type: "mirror:sync",
        data: { origin: "https://transient.example.com", scope: "deps", paths: ["/t"] },
      });

      await handleMirrorQueueBatch(
        makeBatch([
          quotaRender.msg,
          retryRender.msg,
          quotaFinalize.msg,
          retryFinalize.msg,
          quotaSync.msg,
          retrySync.msg,
        ]),
        h.env,
        async () => ({ invalidated: false }),
      );

      for (const m of [quotaRender, quotaFinalize, quotaSync]) {
        expect(m.state).toEqual({ acked: 1, retried: 0 });
      }
      for (const m of [retryRender, retryFinalize, retrySync]) {
        expect(m.state).toEqual({ acked: 0, retried: 1 });
      }
    });

    test("triggers dispatchQueueProvenance when non-mirror messages mutate tags or structuralTables", async () => {
      const h = createHarness();
      seedDepsIndex(h.sqlite, [["entry:1", "/circle"]]);

      await handleMirrorQueueBatch(
        makeBatch([makeQueueMessage({ type: "plugin:entries-changed" }).msg]),
        h.env,
        async () => ({ invalidated: true, mutatedTags: ["entry:1"] }),
      );
      const queueDeps = await findActiveJobByDedupeKey(h.db, "mirror:deps");
      expect(queueDeps).not.toBeNull();
      expect(queueDeps!.meta.paths).toEqual(["/circle"]);
      expect(h.sent).toHaveLength(1);

      await handleMirrorQueueBatch(
        makeBatch([makeQueueMessage({ type: "plugin:theme-changed" }).msg]),
        h.env,
        async () => ({ invalidated: false, structuralTables: ["site_settings"] }),
      );
      const full = await findActiveJobByDedupeKey(h.db, "mirror:full");
      expect(full).not.toBeNull();
      expect(full!.status).toBe("scheduled");

      const sentBefore = h.sent.length;
      await handleMirrorQueueBatch(
        makeBatch([makeQueueMessage({ type: "plugin:noop" }).msg]),
        h.env,
        async () => ({ invalidated: false }),
      );
      expect(h.sent.length).toBe(sentBefore);
    });

    test("provenance dispatch swallows D1 quota errors and propagates non-quota errors", async () => {
      const errSpy = useSpy(console, "error").mockImplementation(() => {});
      const hQuota = createHarness();
      useSpy(hQuota.db, "prepare").mockImplementationOnce(() => {
        throw QUOTA_ERR;
      });
      await expect(
        handleMirrorQueueBatch(
          makeBatch([makeQueueMessage({ type: "plugin:quota-prov" }).msg]),
          hQuota.env,
          async () => ({ invalidated: true, mutatedTags: ["entry:1"] }),
        ),
      ).resolves.toBeUndefined();
      expect(errSpy).toHaveBeenCalled();

      const hBoom = createHarness();
      useSpy(hBoom.db, "prepare").mockImplementationOnce(() => {
        throw new Error("provenance boom");
      });
      await expect(
        handleMirrorQueueBatch(
          makeBatch([makeQueueMessage({ type: "plugin:boom-prov" }).msg]),
          hBoom.env,
          async () => ({ invalidated: true, mutatedTags: ["entry:1"] }),
        ),
      ).rejects.toThrow("provenance boom");
    });
  });

  describe("runMirrorFullSync & registerMirrorKernelService", () => {
    test("registerMirrorKernelService provides runMirrorFullSync as mirrorSync", async () => {
      const kernel = new Kernel();
      registerMirrorKernelService(kernel);
      const service = kernel.service("mirrorSync");
      expect(service).toBe(runMirrorFullSync);
      const h = createHarness({ withMirror: false });
      const out = await (service as typeof runMirrorFullSync)(ORIGIN, h.env, {});
      expect(out.skipped).toBe(true);
    });

    test("skips when no mirror bucket is bound and creates no bgJob", async () => {
      const h = createHarness({ withMirror: false });
      const result = (await runMirrorFullSync(ORIGIN, h.env, { background: true })) as Record<
        string,
        unknown
      >;
      expect(result).toEqual({
        ok: true,
        scope: "full",
        written: 0,
        deleted: 0,
        purged: 0,
        durationMs: 0,
        skipped: true,
      });
      expect(jobCount(h.sqlite)).toBe(0);
      expect(h.sent).toHaveLength(0);
    });

    test("handles inline (queued=false) and background (queued=true) chunk dispatch responses", async () => {
      const dispatchSpy = useSpy(mirrorRuntime, "dispatchMirrorSyncChunked");
      const h = createHarness();

      dispatchSpy.mockResolvedValueOnce({
        queued: false,
        total: 3,
        written: 3,
        deleted: 1,
        purged: 2,
        durationMs: 42,
      } as unknown as Awaited<ReturnType<typeof mirrorRuntime.dispatchMirrorSyncChunked>>);
      const inlineRes = (await runMirrorFullSync(ORIGIN, h.env, { background: false })) as Record<
        string,
        unknown
      >;
      expect(inlineRes).toEqual({
        ok: true,
        scope: "full",
        written: 3,
        deleted: 1,
        purged: 2,
        durationMs: 42,
        background: false,
      });
      expect(dispatchSpy.mock.calls[0]?.[3]).toMatchObject({
        trackProgress: false,
        taskJobId: expect.any(String),
      });

      dispatchSpy.mockResolvedValueOnce({
        queued: true,
        total: 14,
        written: 0,
      } as unknown as Awaited<ReturnType<typeof mirrorRuntime.dispatchMirrorSyncChunked>>);
      const queuedRes = (await runMirrorFullSync(ORIGIN, h.env, { background: true })) as Record<
        string,
        unknown
      >;
      expect(queuedRes).toMatchObject({
        ok: true,
        scope: "full",
        written: 0,
        deleted: 0,
        purged: 0,
        durationMs: 0,
        accepted: true,
        background: true,
        job: { total: 14, status: "running" },
      });
      expect(dispatchSpy.mock.calls[1]?.[3]).toMatchObject({ trackProgress: true });
    });

    test("marks bgJob failed on dispatch error and rethrows", async () => {
      useSpy(mirrorRuntime, "dispatchMirrorSyncChunked").mockRejectedValue(
        new Error("chunk dispatch failed"),
      );
      const h = createHarness();
      await expect(runMirrorFullSync(ORIGIN, h.env, { background: true })).rejects.toThrow(
        "chunk dispatch failed",
      );

      const row = h.sqlite
        .prepare(
          "SELECT id, status, last_error FROM background_jobs WHERE dedupe_key IS NULL AND type = 'mirror:sync'",
        )
        .get() as { id: string; status: string; last_error: string };
      expect(row.status).toBe("failed");
      expect(row.last_error).toBe("chunk dispatch failed");
    });
  });

  describe("collectMirrorCacheNotices", () => {
    test("no mirror bucket is a no-op", async () => {
      const h = createHarness({ withMirror: false });
      const notices: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({
        db: h.db,
        env: h.env,
        origin: ORIGIN,
        notices,
      });
      expect(notices).toEqual([]);
      expect(h.sent).toHaveLength(0);
    });

    test("uninitialized auto-bootstraps when site initialized, no activeFull, and no recent failed", async () => {
      const h = createHarness();
      setSiteInitialized(h.sqlite, true);

      const notices: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({ db: h.db, env: h.env, origin: ORIGIN, notices });
      expect(h.sent).toHaveLength(1);
      expect(bodyOf(h.sent[0]!).type).toBe("mirror:sync");
      expect(bodyOf(h.sent[0]!).data?.scope).toBe("full");
      expect(h.sent[0]!.options).toBeUndefined();

      expect(notices).toHaveLength(1);
      const notice = notices[0]!;
      expect(notice.id).toBe("r2-mirror:uninitialized");
      expect(notice.blocking).toBe(true);
      expect(notice.title).toBe("adminSettings.mirrorNoticeInitTitle");
      expect(notice.description).toBe("adminSettings.mirrorNoticeInitDesc");
      expect(notice.progress).toBeDefined();
      expect(notice.progress?.total).toBe(1);

      const notices2: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({ db: h.db, env: h.env, origin: ORIGIN, notices: notices2 });
      expect(h.sent).toHaveLength(1);
      expect(notices2).toHaveLength(1);
      expect(notices2[0]!.progress).toBeDefined();
    });

    test("uninitialized without site.initialized does not auto-bootstrap and offers sync action", async () => {
      const h = createHarness();
      const notices: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({ db: h.db, env: h.env, origin: ORIGIN, notices });
      expect(h.sent).toHaveLength(0);
      expect(jobCount(h.sqlite, "mirror:full")).toBe(0);
      expect(notices).toHaveLength(1);
      expect(notices[0]!.blocking).toBe(true);
      expect(notices[0]!.progress).toBeUndefined();
      expect(notices[0]!.action?.kind).toBe("sync");
    });

    test("recent failed mirror:full suppresses bootstrap, while old failures do not", async () => {
      const h = createHarness();
      setSiteInitialized(h.sqlite, true);
      const failedJob = await createBackgroundJob(h.db, {
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskFull",
        dedupeKey: "mirror:full",
        status: "queued",
        total: 1,
      });
      await finishMirrorTaskIfLive(h.db, failedJob!.id, failedJob!.generation, "failed", {
        error: "R2 timeout",
      });

      const notices: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({ db: h.db, env: h.env, origin: ORIGIN, notices });
      expect(h.sent).toHaveLength(0);
      expect(await findActiveJobByDedupeKey(h.db, "mirror:full")).toBeNull();
      expect(notices).toHaveLength(1);
      expect(notices[0]!.id).toBe("r2-mirror:uninitialized");
      expect(notices[0]!.blocking).toBe(true);
      expect(notices[0]!.progress).toBeUndefined();
      expect(notices[0]!.action?.kind).toBe("sync");
      expect(notices[0]!.action?.label).toBe("adminSettings.mirrorNoticeSyncNow");

      const staleIso = new Date(Date.now() - 20 * 60_000).toISOString();
      h.sqlite
        .prepare("UPDATE background_jobs SET updated_at = ? WHERE id = ?")
        .run(staleIso, failedJob!.id);
      const afterExpiry: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({
        db: h.db,
        env: h.env,
        origin: ORIGIN,
        notices: afterExpiry,
      });
      expect(h.sent).toHaveLength(1);
      expect(afterExpiry[0]!.progress).toBeDefined();
    });

    test("emits blocking progress notice when activeFull exists without dispatching another sync", async () => {
      const h = createHarness();
      setSiteInitialized(h.sqlite, true);
      const activeFull = (await createBackgroundJob(h.db, {
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskFull",
        dedupeKey: "mirror:full",
        status: "running",
        total: 10,
        meta: { scope: "full" },
      }))!;

      const viaProvidedJobs: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({
        db: h.db,
        env: h.env,
        origin: ORIGIN,
        activeJobs: [activeFull],
        notices: viaProvidedJobs,
      });
      expect(viaProvidedJobs).toHaveLength(1);
      expect(viaProvidedJobs[0]!.id).toBe("r2-mirror:uninitialized");
      expect(viaProvidedJobs[0]!.blocking).toBe(true);
      expect(viaProvidedJobs[0]!.progress).toEqual({
        completed: 0,
        total: 10,
        phase: "full",
        indeterminate: false,
      });
      expect(h.sent).toHaveLength(0);

      const viaDbLookup: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({
        db: h.db,
        env: h.env,
        origin: ORIGIN,
        notices: viaDbLookup,
      });
      expect(viaDbLookup).toHaveLength(1);
      expect(viaDbLookup[0]!.progress?.total).toBe(10);
      expect(h.sent).toHaveLength(0);
    });

    test("emits scheduled notice for scheduled mirror:full", async () => {
      const h = createHarness({ initialR2: summaryR2() });
      const runAfter = new Date(Date.now() + 120_000).toISOString();
      const job = await createBackgroundJob(h.db, {
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskFull",
        dedupeKey: "mirror:full",
        status: "scheduled",
        runAfter,
        total: 1,
      });

      const notices: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({ db: h.db, env: h.env, origin: ORIGIN, notices });
      expect(notices).toHaveLength(1);
      const notice = notices[0]!;
      expect(notice.id).toBe(`r2-mirror:scheduled:${job!.id}`);
      expect(notice.title).toBe("adminSettings.mirrorNoticeScheduledFullTitle");
      expect(notice.description).toBe("adminSettings.mirrorNoticeScheduledDesc");
      expect(notice.tone).toBe("info");
      expect(notice.runAfter).toBe(runAfter);
      expect(notice.action?.kind).toBe("run-now");
      expect(notice.action?.endpoint).toBe(
        `/api/v1/admin/tasks/${encodeURIComponent(job!.id)}/run-now`,
      );
      expect(notice.action?.method).toBe("POST");
    });

    test("emits needs-rebuild notice when initialized and dirty with no activeFull, suppressed by activeFull", async () => {
      const dirtyIso = "2026-12-01T00:00:00.000Z";
      const h = createHarness({
        initialR2: summaryR2({
          [MIRROR_DIRTY_KEY]: JSON.stringify({ dirty: true, updatedAt: dirtyIso }),
        }),
      });
      const notices: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({ db: h.db, env: h.env, origin: ORIGIN, notices });
      expect(notices).toHaveLength(1);
      const notice = notices[0]!;
      expect(notice.id).toBe("r2-mirror:needs-rebuild");
      expect(notice.tone).toBe("warning");
      expect(notice.title).toBe("adminSettings.mirrorNoticeStaleTitle");
      expect(notice.description).toBe("adminSettings.mirrorNoticeStaleDesc");
      expect(notice.action).toEqual({
        label: "adminSettings.mirrorRebuildNow",
        endpoint: "/api/v1/admin/mirror/sync?background=1",
        method: "POST",
        kind: "sync",
      });

      const runningFull = (await createBackgroundJob(h.db, {
        type: "mirror:sync",
        pluginId: "r2-mirror",
        title: "adminSettings.mirrorTaskFull",
        dedupeKey: "mirror:full",
        status: "running",
        total: 10,
      }))!;
      const suppressed: CacheNoticeDTO[] = [];
      await collectMirrorCacheNotices({
        db: h.db,
        env: h.env,
        origin: ORIGIN,
        activeJobs: [runningFull],
        notices: suppressed,
      });
      expect(suppressed).toEqual([]);
    });
  });

  describe("handleMirrorRunNow", () => {
    test("ignores non-mirror:sync jobs and returns false when queue missing", async () => {
      const h = createHarness();
      expect(
        await handleMirrorRunNow({
          env: h.env,
          job: makeJob({ type: "plugin:other", dedupeKey: "other" }),
          origin: ORIGIN,
        }),
      ).toBe(false);

      const noQueue = createHarness({ withQueue: false });
      expect(
        await handleMirrorRunNow({
          env: noQueue.env,
          job: makeJob({ type: "mirror:sync", dedupeKey: "mirror:full" }),
          origin: ORIGIN,
        }),
      ).toBe(false);
      expect(h.sent).toHaveLength(0);
      expect(noQueue.sent).toHaveLength(0);
    });

    test("dispatches deps immediately when not full and paths non-empty, with _job envelope", async () => {
      const h = createHarness();
      const job = makeJob({
        id: "job-deps-run",
        generation: 4,
        type: "mirror:sync",
        dedupeKey: "mirror:deps",
        meta: { scope: "deps", paths: ["/a", "/b", "", 42] },
      });
      expect(await handleMirrorRunNow({ env: h.env, job, origin: ORIGIN })).toBe(true);
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]!.options).toBeUndefined();
      const body = bodyOf(h.sent[0]!);
      expect(body.type).toBe("mirror:sync");
      expect(body.data).toEqual({
        origin: ORIGIN,
        pathname: "/api/v1/admin/mirror/sync",
        method: "POST",
        scope: "deps",
        paths: ["/a", "/b"],
      });
      expect(body._job).toEqual({ id: "job-deps-run", generation: 4, managed: true });
    });

    test("dispatches full sync otherwise (full key, full scope, or empty paths)", async () => {
      const cases: Array<Partial<BackgroundJobDTO>> = [
        { dedupeKey: "mirror:full", meta: { scope: "deps", paths: ["/ignored"] } },
        { dedupeKey: "mirror:deps", meta: { scope: "full", paths: ["/ignored"] } },
        { dedupeKey: "mirror:deps", meta: { scope: "deps", paths: [""] } },
        { dedupeKey: "mirror:queue:deps", meta: {} },
      ];
      for (const overrides of cases) {
        const h = createHarness();
        const job = makeJob({
          id: "job-full-run",
          generation: 2,
          type: "mirror:sync",
          ...overrides,
        });
        expect(await handleMirrorRunNow({ env: h.env, job, origin: ORIGIN })).toBe(true);
        expect(h.sent).toHaveLength(1);
        const body = bodyOf(h.sent[0]!);
        expect(body.data).toEqual({
          origin: ORIGIN,
          pathname: "/api/v1/admin/mirror/sync",
          method: "POST",
          scope: "full",
          tier: "full",
          trackProgress: true,
        });
        expect(body._job).toEqual({ id: "job-full-run", generation: 2, managed: true });
      }
    });
  });

  describe("createPublicMirrorRoutes (/deploy-refresh)", () => {
    test("rejects invalid, missing, and mismatched nonces (401) without consuming valid stored nonce", async () => {
      const app = createPublicMirrorRoutes();
      const h = createHarness({
        initialR2: {
          [DEPLOY_NONCE_KEY]: JSON.stringify({ nonce: NONCE_A, expiresAt: Date.now() + 60_000 }),
        },
      });

      const missing = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, { method: "POST" }),
        h.env,
      );
      expect(missing.status).toBe(401);

      const malformed = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: "not-64-hex" },
        }),
        h.env,
      );
      expect(malformed.status).toBe(401);

      const mismatch = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: NONCE_B },
        }),
        h.env,
      );
      expect(mismatch.status).toBe(401);
      expect(h.stored.has(DEPLOY_NONCE_KEY)).toBe(true);
      expect(h.sent).toHaveLength(0);

      const noStored = createHarness();
      const noStoredRes = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: NONCE_A },
        }),
        noStored.env,
      );
      expect(noStoredRes.status).toBe(401);

      const noMirror = createHarness({ withMirror: false });
      const noMirrorRes = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: NONCE_A },
        }),
        noMirror.env,
      );
      expect(noMirrorRes.status).toBe(401);
    });

    test("expired or malformed stored nonces fail 401 and are deleted from R2", async () => {
      const app = createPublicMirrorRoutes();
      const h = createHarness({
        initialR2: {
          [DEPLOY_NONCE_KEY]: JSON.stringify({ nonce: NONCE_A, expiresAt: Date.now() - 1000 }),
        },
      });
      const expiredRes = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: NONCE_A },
        }),
        h.env,
      );
      expect(expiredRes.status).toBe(401);
      expect(h.stored.has(DEPLOY_NONCE_KEY)).toBe(false);
      expect(h.sent).toHaveLength(0);

      for (const badValue of [
        "{not-json",
        JSON.stringify({ nonce: "too-short", expiresAt: Date.now() + 60_000 }),
        JSON.stringify({ nonce: NONCE_A, expiresAt: "later" }),
      ]) {
        const bad = createHarness({ initialR2: { [DEPLOY_NONCE_KEY]: badValue } });
        const res = await app.fetch(
          new Request(`${ORIGIN}/deploy-refresh`, {
            method: "POST",
            headers: { [DEPLOY_NONCE_HEADER]: NONCE_A },
          }),
          bad.env,
        );
        expect(res.status).toBe(401);
        expect(bad.stored.has(DEPLOY_NONCE_KEY)).toBe(false);
        expect(bad.sent).toHaveLength(0);
      }
    });

    test("valid nonce is consumed before enqueue, enqueues mirror:full (202), and rejects replay", async () => {
      const app = createPublicMirrorRoutes();
      const h = createHarness({
        initialR2: {
          [DEPLOY_NONCE_KEY]: JSON.stringify({ nonce: NONCE_A, expiresAt: Date.now() + 60_000 }),
        },
      });
      const requestInit = {
        method: "POST",
        headers: { [DEPLOY_NONCE_HEADER]: NONCE_A },
      };
      const res = await app.fetch(new Request(`${ORIGIN}/deploy-refresh`, requestInit), h.env);
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({ ok: true, queued: true });
      expect(res.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBe("1");
      expect(h.stored.has(DEPLOY_NONCE_KEY)).toBe(false);

      const deleteIdx = h.operations.indexOf(`delete:${DEPLOY_NONCE_KEY}`);
      const sendIdx = h.operations.indexOf("queue:send");
      expect(deleteIdx).toBeGreaterThanOrEqual(0);
      expect(sendIdx).toBeGreaterThan(deleteIdx);

      expect(h.sent).toHaveLength(1);
      const body = bodyOf(h.sent[0]!);
      expect(body.type).toBe("mirror:sync");
      expect(body.data).toMatchObject({
        origin: ORIGIN,
        pathname: "/api/v1/mirror/deploy-refresh",
        method: "POST",
        scope: "full",
        tier: "full",
        trackProgress: true,
      });
      expect(body._job?.id).toBeTruthy();
      const row = readJobRow(h.sqlite, body._job!.id!);
      expect(row?.status).toBe("queued");
      expect(JSON.parse(row!.meta_json).source).toBe("deploy-refresh");

      const replay = await app.fetch(new Request(`${ORIGIN}/deploy-refresh`, requestInit), h.env);
      expect(replay.status).toBe(401);
      expect(h.sent).toHaveLength(1);
    });

    test("bootstrap header skips uninitialized site (200) after consuming nonce and enqueues initialized site", async () => {
      const app = createPublicMirrorRoutes();
      const uninitialized = createHarness({
        initialR2: {
          [DEPLOY_NONCE_KEY]: JSON.stringify({ nonce: NONCE_A, expiresAt: Date.now() + 60_000 }),
        },
      });
      const res1 = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: NONCE_A, "X-Rin-Mirror-Bootstrap": "1" },
        }),
        uninitialized.env,
      );
      expect(res1.status).toBe(200);
      expect(await res1.json()).toEqual({
        ok: true,
        queued: false,
        skipped: "site-uninitialized",
      });
      expect(uninitialized.stored.has(DEPLOY_NONCE_KEY)).toBe(false);
      expect(uninitialized.sent).toHaveLength(0);
      expect(jobCount(uninitialized.sqlite)).toBe(0);

      setSiteInitialized(uninitialized.sqlite, true);
      uninitialized.stored.set(
        DEPLOY_NONCE_KEY,
        JSON.stringify({ nonce: NONCE_A, expiresAt: Date.now() + 60_000 }),
      );
      const res2 = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: NONCE_A, "X-Rin-Mirror-Bootstrap": "1" },
        }),
        uninitialized.env,
      );
      expect(res2.status).toBe(202);
      expect(await res2.json()).toEqual({ ok: true, queued: true });
      expect(uninitialized.sent).toHaveLength(1);
      const row = uninitialized.sqlite
        .prepare("SELECT meta_json FROM background_jobs WHERE dedupe_key = 'mirror:full'")
        .get() as { meta_json: string };
      expect(JSON.parse(row.meta_json).source).toBe("deploy-bootstrap");
    });

    test("marks bgJob failed when queue send fails after nonce consumption", async () => {
      useSpy(console, "error").mockImplementation(() => {});
      const app = createPublicMirrorRoutes();
      const h = createHarness({
        initialR2: {
          [DEPLOY_NONCE_KEY]: JSON.stringify({ nonce: NONCE_A, expiresAt: Date.now() + 60_000 }),
        },
        sendImpl: async () => {
          throw new Error("deploy queue down");
        },
      });
      const res = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: NONCE_A },
        }),
        h.env,
      );
      expect(res.status).toBe(500);
      expect(h.stored.has(DEPLOY_NONCE_KEY)).toBe(false);
      const row = h.sqlite
        .prepare(
          "SELECT status, last_error FROM background_jobs WHERE dedupe_key IS NULL AND type = 'mirror:sync'",
        )
        .get() as { status: string; last_error: string };
      expect(row.status).toBe("failed");
      expect(row.last_error).toBe("deploy queue down");
    });

    test("handles mixed-case hex, final-char mismatch, missing queue, and nonce delete failure", async () => {
      const app = createPublicMirrorRoutes();
      const mixedCase = NONCE_A.slice(0, 32).toUpperCase() + NONCE_A.slice(32).toLowerCase();
      const finalCharDiff = `${NONCE_A.slice(0, -1)}${NONCE_A.endsWith("a") ? "b" : "a"}`;

      // Equal-length mismatch differing only at the final char -> 401 and nonce retained
      const hMismatch = createHarness({
        initialR2: {
          [DEPLOY_NONCE_KEY]: JSON.stringify({ nonce: NONCE_A, expiresAt: Date.now() + 60_000 }),
        },
      });
      const resMismatch = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: finalCharDiff },
        }),
        hMismatch.env,
      );
      expect(resMismatch.status).toBe(401);
      expect(hMismatch.stored.has(DEPLOY_NONCE_KEY)).toBe(true);
      expect(hMismatch.sent).toHaveLength(0);

      // Missing queue -> 401 and zero side effects
      const hNoQueue = createHarness({
        withQueue: false,
        initialR2: {
          [DEPLOY_NONCE_KEY]: JSON.stringify({ nonce: NONCE_A, expiresAt: Date.now() + 60_000 }),
        },
      });
      const resNoQueue = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: NONCE_A },
        }),
        hNoQueue.env,
      );
      expect(resNoQueue.status).toBe(401);
      expect(hNoQueue.stored.has(DEPLOY_NONCE_KEY)).toBe(true);

      // Nonce delete failure prevents dispatch
      const hDeleteFail = createHarness({
        initialR2: {
          [DEPLOY_NONCE_KEY]: JSON.stringify({ nonce: NONCE_A, expiresAt: Date.now() + 60_000 }),
        },
      });
      const origDelete = hDeleteFail.bucket.delete.bind(hDeleteFail.bucket);
      useSpy(hDeleteFail.bucket, "delete").mockImplementation(async (keys) => {
        if (keys === DEPLOY_NONCE_KEY) throw new Error("r2 delete down");
        return origDelete(keys);
      });
      const resDeleteFail = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: NONCE_A },
        }),
        hDeleteFail.env,
      );
      expect(resDeleteFail.status).toBe(500);
      expect(hDeleteFail.sent).toHaveLength(0);

      // Mixed-case valid hex accepted
      const hMixed = createHarness({
        initialR2: {
          [DEPLOY_NONCE_KEY]: JSON.stringify({ nonce: NONCE_A, expiresAt: Date.now() + 60_000 }),
        },
      });
      const resMixed = await app.fetch(
        new Request(`${ORIGIN}/deploy-refresh`, {
          method: "POST",
          headers: { [DEPLOY_NONCE_HEADER]: mixedCase },
        }),
        hMixed.env,
      );
      expect(resMixed.status).toBe(202);
      expect(hMixed.stored.has(DEPLOY_NONCE_KEY)).toBe(false);
      expect(hMixed.sent).toHaveLength(1);
    });
  });

  describe("createAdminMirrorRoutes (/status, /sync)", () => {
    test("/status returns bound:false and private, no-store when unbound", async () => {
      const h = createHarness({ withMirror: false });
      const app = createAdminMirrorRoutes(() => undefined);
      const res = await fetchAdminRoutes(app, h.env, "/status");
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await res.json()).toEqual({
        bound: false,
        bindingName: null,
        initialized: false,
        pageCount: 0,
        epoch: null,
        siteOrigin: ORIGIN,
        job: null,
        needsRebuild: false,
        dirtyUpdatedAt: null,
        staleEntryCount: 0,
      });
    });

    test("/status returns full status DTO with private, no-store when bound, and requires permission", async () => {
      const dirtyIso = "2026-12-01T00:00:00.000Z";
      const h = createHarness({
        initialR2: summaryR2({
          [MIRROR_DIRTY_KEY]: JSON.stringify({ dirty: true, updatedAt: dirtyIso }),
        }),
      });
      const app = createAdminMirrorRoutes(() => undefined);
      const res = await fetchAdminRoutes(app, h.env, "/status");
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await res.json()).toEqual({
        bound: true,
        bindingName: "SITE_BUCKET",
        initialized: true,
        pageCount: 7,
        epoch: 9,
        siteOrigin: ORIGIN,
        job: null,
        needsRebuild: true,
        dirtyUpdatedAt: dirtyIso,
        staleEntryCount: 0,
      });

      const unauth = await fetchAdminRoutes(app, h.env, "/status", undefined, null);
      expect(unauth.status).toBe(401);

      const forbidden = await fetchAdminRoutes(app, h.env, "/status", undefined, {
        id: 2,
        role: "member",
      } as never);
      expect(forbidden.status).toBe(403);
    });

    test("/sync rejects unauthenticated (401) and non-admin (403) callers with zero dispatch side effects", async () => {
      const h = createHarness();
      let invoked = 0;
      const app = createAdminMirrorRoutes(() => async () => {
        invoked += 1;
        return {
          ok: true,
          scope: "full",
          written: 0,
          deleted: 0,
          purged: 0,
          durationMs: 0,
        };
      });
      const unauth = await fetchAdminRoutes(app, h.env, "/sync", { method: "POST" }, null);
      expect(unauth.status).toBe(401);
      const forbidden = await fetchAdminRoutes(app, h.env, "/sync", { method: "POST" }, {
        id: 2,
        role: "member",
      } as never);
      expect(forbidden.status).toBe(403);
      expect(invoked).toBe(0);
    });

    test("/sync returns 400 when unbound or when mirrorSync handler is unavailable", async () => {
      const noopSync = async () => ({
        ok: true as const,
        scope: "full",
        written: 0,
        deleted: 0,
        purged: 0,
        durationMs: 0,
      });

      const unbound = createHarness({ withMirror: false });
      const resUnbound = await fetchAdminRoutes(
        createAdminMirrorRoutes(() => noopSync),
        unbound.env,
        "/sync",
        { method: "POST" },
      );
      expect(resUnbound.status).toBe(400);

      const bound = createHarness();
      const resNoHandler = await fetchAdminRoutes(
        createAdminMirrorRoutes(() => undefined),
        bound.env,
        "/sync",
        { method: "POST" },
      );
      expect(resNoHandler.status).toBe(400);
    });

    test("/sync returns 202 + X-Rin-Task-Queued=1 when accepted and 200 otherwise", async () => {
      const h = createHarness();
      const calls: Array<[string, RinEnv, { background?: boolean } | undefined]> = [];
      const acceptedApp = createAdminMirrorRoutes(() => async (origin, env, options) => {
        calls.push([origin, env, options]);
        return {
          ok: true,
          scope: "full",
          written: 0,
          deleted: 0,
          purged: 0,
          durationMs: 0,
          accepted: true,
          background: true,
        };
      });

      const resAccepted = await fetchAdminRoutes(acceptedApp, h.env, "/sync?background=1", {
        method: "POST",
      });
      expect(resAccepted.status).toBe(202);
      expect(resAccepted.headers.get("X-Rin-Task-Queued")).toBe("1");
      const acceptedJson = (await resAccepted.json()) as { accepted?: boolean };
      expect(acceptedJson.accepted).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toEqual([ORIGIN, h.env, { background: true }]);

      const inlineCalls: Array<[string, RinEnv, { background?: boolean } | undefined]> = [];
      const inlineApp = createAdminMirrorRoutes(() => async (origin, env, options) => {
        inlineCalls.push([origin, env, options]);
        return {
          ok: true,
          scope: "full",
          written: 5,
          deleted: 0,
          purged: 0,
          durationMs: 12,
          background: false,
        };
      });
      const resInline = await fetchAdminRoutes(inlineApp, h.env, "/sync", { method: "POST" });
      expect(resInline.status).toBe(200);
      expect(resInline.headers.get("X-Rin-Task-Queued")).toBeNull();
      expect(((await resInline.json()) as { written: number }).written).toBe(5);
      expect(inlineCalls).toEqual([[ORIGIN, h.env, { background: false }]]);
    });
  });
});

describe("Track 1 (Promoted): Unindexed provenance fallbacks & mirror:tail removal", () => {
  test("dispatchQueueProvenance escalates missing or empty index with public tags to mirror:full, ignoring private-only tags", async () => {
    const missing = createHarness({ withDepsTable: false });
    await dispatchQueueProvenance(missing.env, ORIGIN, ["entry:1", "table:entries"], []);
    expect(missing.sent).toHaveLength(1);
    const missingFull = await findActiveJobByDedupeKey(missing.db, "mirror:full");
    expect(missingFull?.status).toBe("scheduled");
    expect(missingFull?.meta.reason).toBe("queue:unindexed");

    const empty = createHarness();
    await dispatchQueueProvenance(empty.env, ORIGIN, ["entry:1", "entry:2"], []);
    expect(empty.sent).toHaveLength(1);
    const emptyFull = await findActiveJobByDedupeKey(empty.db, "mirror:full");
    expect(emptyFull?.status).toBe("scheduled");
    expect(emptyFull?.meta.reason).toBe("queue:unindexed");

    const priv = createHarness();
    await dispatchQueueProvenance(priv.env, ORIGIN, ["table:sessions", "setting:ai.key"], []);
    expect(priv.sent).toHaveLength(0);
    expect(await findActiveJobByDedupeKey(priv.db, "mirror:full")).toBeNull();
  });

  test("handleMirrorAfterApiMutation escalates unindexed public mutations to mirror:full when the deps index is unusable", async () => {
    const absent = createHarness();
    const outAbsent = await callAfterMutation(absent.env, {
      pathname: "/api/v1/admin/entries/7",
      method: "PUT",
      mutatedTags: ["entry:7"],
      affectedPaths: [],
    });
    expect(outAbsent.headers.get("X-Rin-Task-Queued")).toBe("1");
    const absentFull = await findActiveJobByDedupeKey(absent.db, "mirror:full");
    expect(absentFull?.status).toBe("scheduled");
    expect(absentFull?.meta.reason).toBe("PUT /api/v1/admin/entries/7 (unindexed)");

    // A valid nonmatching index needs no rebuild.
    const indexed = createHarness({
      initialR2: {
        [PAGE_INPUT_DEPS_R2_KEY]: JSON.stringify({ version: 1, byPath: { "/": ["entries:list"] } }),
      },
    });
    const outIndexed = await callAfterMutation(indexed.env, {
      mutatedTags: ["entry:7"],
      affectedPaths: [],
    });
    expect(outIndexed.headers.get("X-Rin-Task-Queued")).toBeNull();
    expect(indexed.sent).toHaveLength(0);

    // Private-only tags -> no escalation even when index absent
    const priv = createHarness();
    const outPriv = await callAfterMutation(priv.env, {
      mutatedTags: ["table:sessions"],
      affectedPaths: [],
    });
    expect(outPriv.headers.get("X-Rin-Task-Queued")).toBeNull();
    expect(priv.sent).toHaveLength(0);

    // Defer header suppresses unindexed fallback
    const deferred = createHarness();
    const deferRes = new Response("{}", {
      status: 200,
      headers: { "X-Rin-Task-Defer-Mirror": "1" },
    });
    const outDeferred = await callAfterMutation(deferred.env, {
      mutatedTags: ["entry:7"],
      affectedPaths: [],
      response: deferRes,
    });
    expect(outDeferred.headers.get("X-Rin-Task-Queued")).toBeNull();
    expect(deferred.sent).toHaveLength(0);
  });

  test("collectMirrorCacheNotices ignores scheduled mirror:tail jobs and issues 0 mirror:tail queries", async () => {
    const h = createHarness({ initialR2: summaryR2() });
    await createBackgroundJob(h.db, {
      type: "mirror:sync",
      pluginId: "r2-mirror",
      title: "adminSettings.mirrorTaskTail",
      dedupeKey: "mirror:tail",
      status: "scheduled",
      runAfter: new Date(Date.now() + 90_000).toISOString(),
      total: 1,
    });

    const boundArgs: unknown[] = [];
    const origPrepare = h.db.prepare.bind(h.db);
    let queryCount = 0;
    useSpy(h.db, "prepare").mockImplementation((sql: string) => {
      queryCount += 1;
      const stmt = origPrepare(sql);
      const origBind = stmt.bind.bind(stmt);
      stmt.bind = (...args: unknown[]) => {
        boundArgs.push(...args);
        return origBind(...args);
      };
      return stmt;
    });

    const notices: CacheNoticeDTO[] = [];
    await collectMirrorCacheNotices({ db: h.db, env: h.env, origin: ORIGIN, notices });
    expect(notices).toEqual([]);
    expect(queryCount).toBe(1);
    expect(boundArgs).not.toContain("mirror:tail");
  });
});

describe("mirror scheduling races", () => {
  test("concurrent first creation and subsequent API/queue writes preserve both persisted payloads", async () => {
    const h = createHarness({
      initialR2: {
        [MANIFEST_KEY]: JSON.stringify({ epoch: 1, keys: ["queued/index.html"] }),
        [PAGE_INPUT_DEPS_R2_KEY]: JSON.stringify({ byPath: { "/queued": ["entry:2"] } }),
      },
    });
    await Promise.all([
      dispatchAffectedPathsSync(h.env, ORIGIN, ["/a"], {
        structuralTables: ["entry_tags"],
        targets: ["entry:1"],
        d1Bookmark: "first",
      }),
      dispatchAffectedPathsSync(h.env, ORIGIN, ["/b"], { d1Bookmark: "second" }),
      dispatchQueueProvenance(h.env, ORIGIN, ["entry:2"], ["entries"]),
    ]);
    const rows = h.sqlite
      .query("SELECT generation,meta_json,retry_payload_json FROM background_jobs")
      .all() as { generation: number; meta_json: string; retry_payload_json: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.generation).toBe(3);
    expect(rows[0]!.meta_json).toBe(rows[0]!.retry_payload_json);
    const expected = {
      scope: "deps",
      paths: ["/a", "/b", "/queued"],
      structuralTables: ["entries", "entry_tags"],
      targets: ["entry:1", "entry:2"],
      d1Bookmark: "first-primary",
    };
    expect(JSON.parse(rows[0]!.meta_json)).toMatchObject(expected);
    expect(bodyOf(h.sent.at(-1)!).data).toMatchObject(expected);
  });

  test("simultaneous first writers merge structural facts, targets and both payloads", async () => {
    const h = createHarness();
    await Promise.all([
      dispatchAffectedPathsSync(h.env, ORIGIN, [], {
        structuralTables: ["entry_tags"],
        targets: ["entry:7"],
        d1Bookmark: "earlier",
      }),
      dispatchAffectedPathsSync(h.env, ORIGIN, ["/a"], { d1Bookmark: "later" }),
      dispatchAffectedPathsSync(h.env, ORIGIN, ["/b"]),
    ]);
    const job = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
    expect(jobCount(h.sqlite)).toBe(1);
    expect(job.generation).toBe(3);
    expect(job.meta).toMatchObject({
      scope: "deps",
      structuralTables: ["entry_tags"],
      targets: ["entry:7"],
      paths: ["/a", "/b"],
      d1Bookmark: "first-primary",
    });
    const retry = await h.db
      .prepare("SELECT retry_payload_json FROM background_jobs WHERE id = ?")
      .bind(job.id)
      .first<string>("retry_payload_json");
    expect(JSON.parse(retry!)).toEqual(job.meta);
    await handleMirrorRunNow({ env: h.env, origin: ORIGIN, job });
    expect(bodyOf(h.sent.at(-1)!).data).toMatchObject({
      structuralTables: ["entry_tags"],
      targets: ["entry:7"],
      d1Bookmark: "first-primary",
    });
  });

  test("structural-only run-now retains intent and merged UTF-8 overflow promotes to compact full", async () => {
    const h = createHarness();
    await dispatchAffectedPathsSync(h.env, ORIGIN, [], {
      structuralTables: ["categories"],
      targets: ["category:1"],
    });
    const scheduled = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
    await handleMirrorRunNow({ env: h.env, origin: ORIGIN, job: scheduled });
    expect(bodyOf(h.sent.at(-1)!).data).toMatchObject({
      scope: "deps",
      paths: [],
      structuralTables: ["categories"],
      targets: ["category:1"],
    });
    for (const c of ["甲", "乙"])
      await dispatchAffectedPathsSync(h.env, ORIGIN, [`/${c.repeat(2800)}`]);
    await dispatchAffectedPathsSync(h.env, ORIGIN, ["/tiny"]);
    const row = h.sqlite
      .prepare("SELECT meta_json, retry_payload_json, retryable FROM background_jobs")
      .get() as { meta_json: string; retry_payload_json: string; retryable: number };
    expect(row.retryable).toBe(1);
    expect(row.meta_json).toBe(row.retry_payload_json);
    expect(JSON.parse(row.meta_json)).toMatchObject({ scope: "full", tier: "full" });
    expect(row.meta_json.length).toBeLessThan(1024);
  });

  test("a running publisher retains ownership while newer generations wait", async () => {
    const h = createHarness();
    await enqueueMirrorFullDebounced(h.env, ORIGIN, "first");
    const first = (await findActiveJobByDedupeKey(h.db, "mirror:full"))!;
    expect(await claimMirrorPublisher(h.db, first.id, first.generation)).toBe(true);
    await dispatchAffectedPathsSync(h.env, ORIGIN, ["/after-start"]);
    const next = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
    expect(next.meta.paths).toEqual(["/after-start"]);
    expect(await claimMirrorPublisher(h.db, next.id, next.generation)).toBe(false);
    await enqueueMirrorFullDebounced(h.env, ORIGIN, "second", { immediate: true });
    const second = (await findActiveJobByDedupeKey(h.db, "mirror:full"))!;
    expect(second.id).not.toBe(first.id);
    expect((await getJobById(h.db, first.id))?.status).toBe("running");
    expect(await claimMirrorPublisher(h.db, second.id, second.generation)).toBe(false);
    await finishMirrorTaskIfLive(h.db, first.id, first.generation, "completed");
    expect(await claimMirrorPublisher(h.db, second.id, second.generation + 1)).toBe(false);
    expect(await claimMirrorPublisher(h.db, second.id, second.generation)).toBe(true);
    expect(await isMirrorTaskSuperseded(h.db, first.id, first.generation)).toBe(true);
  });
});

test("legacy payload drift is repaired and old generations cannot publish or finish absorbed successors", async () => {
  const h = createHarness();
  await dispatchAffectedPathsSync(h.env, ORIGIN, ["/old"]);
  h.sqlite.exec(
    `UPDATE background_jobs SET retry_payload_json = '{"paths":["/retry"],"structuralTables":["entries"]}'`,
  );
  await dispatchAffectedPathsSync(h.env, ORIGIN, ["/new"]);
  const deps = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
  expect(deps.meta.paths).toEqual(["/new", "/old", "/retry"]);
  expect(deps.meta.structuralTables).toEqual(["entries"]);
  const owner = (await createBackgroundJob(h.db, { type: "mirror:sync", status: "queued" }))!;
  const other = (await createBackgroundJob(h.db, { type: "mirror:sync", status: "queued" }))!;
  expect(await claimMirrorPublisher(h.db, owner.id, 1)).toBe(true);
  const jobId = "race";
  const plan = {
    jobId,
    scope: "deps",
    startedAt: new Date().toISOString(),
    epoch: 3,
    baseKeys: ["index.html"],
    keysToDelete: [],
    writtenKeys: [],
    pathsToWrite: [],
    taskJobId: owner.id,
    taskGeneration: 1,
    absorbedJobs: [
      { id: deps.id, generation: deps.generation },
      { id: other.id, generation: 1 },
    ],
  };
  h.stored.set(mirrorJobPlanKey(jobId), JSON.stringify(plan));
  await dispatchAffectedPathsSync(h.env, ORIGIN, ["/newer"]);
  await mirrorRuntime.processMirrorFinalize(h.env, {
    jobId,
    origin: ORIGIN,
    taskJobId: owner.id,
    taskGeneration: 2,
  });
  expect(h.stored.has(MANIFEST_KEY)).toBe(false);
  expect((await getJobById(h.db, other.id))?.status).toBe("queued");
  await mirrorRuntime.processMirrorFinalize(h.env, {
    jobId,
    origin: ORIGIN,
    taskJobId: owner.id,
    taskGeneration: 1,
  });
  expect(h.stored.has(MANIFEST_KEY)).toBe(true);
  expect((await getJobById(h.db, owner.id))?.status).toBe("completed");
  expect((await getJobById(h.db, other.id))?.status).toBe("completed");
  expect((await getJobById(h.db, deps.id))?.status).toBe("scheduled");
});

test("a draft compile miss is private but publication before initial indexing requests reconciliation", async () => {
  const h = createHarness({
    initialR2: {
      [MANIFEST_KEY]: JSON.stringify({ epoch: 1, keys: ["index.html"] }),
      [PAGE_INPUT_DEPS_R2_KEY]: JSON.stringify({ byPath: { "/": ["entries:list"] } }),
    },
  });
  h.sqlite.exec("INSERT INTO entries (id,slug,status) VALUES (1,'new','draft')");
  await dispatchQueueProvenance(h.env, ORIGIN, ["entry:1"], []);
  expect(h.sent).toHaveLength(0);
  h.sqlite.exec("UPDATE entries SET status='published' WHERE id=1");
  await dispatchQueueProvenance(h.env, ORIGIN, ["entry:1"], []);
  expect(bodyOf(h.sent[0]!).data).toMatchObject({
    scope: "deps",
    structuralTables: ["entries"],
    targets: ["entry:1"],
  });
});

test("hint union is order independent, associative and idempotent", () => {
  const a = { paths: ["/b", "/a"], d1Bookmark: "one" };
  const b = { paths: [], structuralTables: ["entries"], targets: ["entry:3"] };
  const c = { paths: ["/c"], structuralTables: ["tags"], d1Bookmark: "two" };
  const joined = mergeMirrorIntent(a, b, c);
  expect(joined).toEqual({
    scope: "deps",
    paths: ["/a", "/b", "/c"],
    structuralTables: ["entries", "tags"],
    targets: ["entry:3"],
    d1Bookmark: "first-primary",
  });
  expect(mergeMirrorIntent(b, mergeMirrorIntent(c, a))).toEqual(joined);
  expect(mergeMirrorIntent(joined, joined)).toEqual(joined);
  expect(mergeMirrorIntent(joined, { scope: "full" })).toEqual({
    scope: "full",
    tier: "full",
    d1Bookmark: "first-primary",
  });
});

test("a generation changed during SSR cannot PUT older bytes", async () => {
  const h = createHarness({ initialR2: { "post/a/index.html": "new" } });
  const task = (await createBackgroundJob(h.db, { type: "mirror:sync", status: "running" }))!;
  useSpy(webHost, "handleSsrRequest").mockImplementation(async () => {
    h.sqlite
      .prepare("UPDATE background_jobs SET generation = generation + 1 WHERE id = ?")
      .run(task.id);
    return new Response("old");
  });
  const out = await renderPathToR2Detailed(
    h.bucket,
    h.env,
    ORIGIN,
    "/post/a",
    undefined,
    undefined,
    undefined,
    undefined,
    { taskJobId: task.id, taskGeneration: task.generation },
  );
  expect(out.status).toBe("failed");
  expect(h.stored.get("post/a/index.html")).toBe("new");
  expect(h.operations).not.toContain("put:post/a/index.html");
});

test("SDK retries cannot supersede a scheduled or running successor", async () => {
  for (const running of [false, true]) {
    const h = createHarness();
    await dispatchAffectedPathsSync(h.env, ORIGIN, ["/old"]);
    const first = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
    if (running) await finishJob(h.db, first.id, "failed");
    else await finishMirrorTaskIfLive(h.db, first.id, first.generation, "failed");
    await dispatchAffectedPathsSync(h.env, ORIGIN, ["/fresh"]);
    const fresh = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
    if (running) expect(await claimMirrorPublisher(h.db, fresh.id, fresh.generation)).toBe(true);
    const retry = (await retryBackgroundJob(h.db, h.env, first.id))!;
    expect(retry.meta.paths).toEqual(["/old"]);
    expect(retry.dedupeKey).toBeNull();
    expect((await getJobById(h.db, fresh.id))?.status).toBe(running ? "running" : "scheduled");
    if (running) expect(await claimMirrorPublisher(h.db, retry.id, retry.generation)).toBe(false);
  }
});

test("lost chunks expire before a successor claims a primary-backed recovery rebuild", async () => {
  const h = createHarness();
  await dispatchAffectedPathsSync(h.env, ORIGIN, ["/first"]);
  const owner = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
  expect(await claimMirrorPublisher(h.db, owner.id, owner.generation)).toBe(true);
  h.sqlite.exec("UPDATE background_jobs SET updated_at = '2000-01-01T00:00:00.000Z'");
  await dispatchAffectedPathsSync(h.env, ORIGIN, ["/next"]);
  const next = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
  const result = await mirrorRuntime.dispatchMirrorSyncChunked(
    h.env,
    ORIGIN,
    { scope: "deps", paths: ["/next"] },
    { taskJobId: next.id, taskGeneration: next.generation },
  );
  expect(result.busy).toBeUndefined();
  expect(result.total).toBeGreaterThan(1);
  expect((await getJobById(h.db, owner.id))?.status).toBe("failed");
  expect(await isMirrorTaskSuperseded(h.db, owner.id, owner.generation)).toBe(true);
});

test("terminal chunk errors release publication on quota acknowledgement and retry exhaustion", async () => {
  for (const error of [QUOTA_ERR, new Error("receipt failed")]) {
    const h = createHarness();
    await dispatchAffectedPathsSync(h.env, ORIGIN, ["/first"]);
    const owner = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
    await claimMirrorPublisher(h.db, owner.id, owner.generation);
    useSpy(mirrorRuntime, "processMirrorRenderBatch").mockRejectedValueOnce(error);
    const message = makeQueueMessage(
      {
        type: "mirror:render-batch",
        data: {
          jobId: "chunk",
          origin: ORIGIN,
          taskJobId: owner.id,
          taskGeneration: owner.generation,
        },
      },
      error === QUOTA_ERR ? 1 : 3,
    );
    await handleMirrorQueueBatch(makeBatch([message.msg]), h.env, async () => ({
      invalidated: false,
    }));
    expect(message.state.acked).toBe(error === QUOTA_ERR ? 1 : 0);
    expect((await getJobById(h.db, owner.id))?.status).toBe("failed");
    await dispatchAffectedPathsSync(h.env, ORIGIN, ["/next"]);
    const next = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
    expect(await claimMirrorPublisher(h.db, next.id, next.generation)).toBe(true);
  }
});

test("busy delivery backs off and stops without taking the active owner's lock", async () => {
  const h = createHarness();
  await dispatchAffectedPathsSync(h.env, ORIGIN, ["/owner"]);
  const owner = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
  await claimMirrorPublisher(h.db, owner.id, owner.generation);
  await dispatchAffectedPathsSync(h.env, ORIGIN, ["/waiting"]);
  const waiting = (await findActiveJobByDedupeKey(h.db, "mirror:deps"))!;
  const body = bodyOf(h.sent.at(-1)!);
  for (const deferrals of [0, 5, 12]) {
    const delivery = makeQueueMessage({ ...body, deferrals });
    const before = h.sent.length;
    await handleMirrorQueueBatch(makeBatch([delivery.msg]), h.env, async () => ({
      invalidated: false,
    }));
    expect(delivery.state.acked).toBe(1);
    if (deferrals === 12) expect(h.sent.length).toBe(before);
    else expect(h.sent.at(-1)?.options?.delaySeconds).toBe(deferrals === 0 ? 5 : 120);
  }
  expect((await getJobById(h.db, waiting.id))?.status).toBe("failed");
  expect((await getJobById(h.db, owner.id))?.phase).toBe("mirror:publishing");
});
