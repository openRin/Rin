import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CacheNoticeDTO, RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { type MarkdownPluginHooks, RENDER_VERSION } from "@openrin/markdown/edge";
import type { QueueTaskContext } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import {
  cancelBackgroundJob,
  createBackgroundJob,
  createQueueTaskJobHandle,
  getJobById,
} from "@openrin/server/task-manager";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { createMomentsRoutes } from "../server/moments.ts";
import { createMomentsAdminRoutes } from "../server/moments-stale-renders.ts";
import {
  collectMomentsCacheNotices,
  handleRerenderStaleMomentsTask,
  RERENDER_STALE_MOMENTS_TASK,
} from "../server/stale-renders-worker.ts";
import { momentsServerPlugin } from "../server.ts";

function setupMomentsDb(opts?: { withRenderVersion?: boolean }) {
  const withRenderVersion = opts?.withRenderVersion ?? true;
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  const files = [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
    ...(withRenderVersion ? ["../../../../migrations/0018_moment_render_version.sql"] : []),
  ];
  for (const file of files) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?), (2, 'author', 'Author', 'hash', 'author', 'active', ?, ?)",
    )
    .run(now, now, now, now);
  sqlite
    .prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('cache.epoch', '1', 0, ?)",
    )
    .run(now);
  const d1 = createSqliteD1Mock(sqlite) as unknown as D1Database;
  const readEpoch = () => {
    const row = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string } | null;
    return Number(row?.value_json ?? 0);
  };
  return { sqlite, d1, readEpoch, now };
}

function makeApp(
  d1: D1Database,
  user: { id: number; role: "admin" | "author"; status: "active"; displayName: string },
  getMarkdownHooks?: () => MarkdownPluginHooks | undefined,
) {
  const app = new Router<ServerEnv>();
  app.onError(handleAppError);
  app.use("*", async (c, next) => {
    c.set("db" as never, d1 as never);
    c.set("rawDb" as never, d1 as never);
    c.set("user" as never, user as never);
    await next();
  });
  app.route("/v1/moments", createMomentsRoutes(undefined, getMarkdownHooks));
  app.route("/v1/admin/moments", createMomentsAdminRoutes(getMarkdownHooks));
  const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const req = (path: string, init?: RequestInit, envExtra?: Record<string, unknown>) =>
    app.fetch(
      new Request(`https://rin.example${path}`, init),
      { DB: d1, ...envExtra } as never,
      execCtx,
    );
  return { req };
}

describe("moments render_version tracking and stale-render recovery (#849)", () => {
  test("POST /v1/moments persists RENDER_VERSION and falls back cleanly before migration", async () => {
    const migrated = setupMomentsDb({ withRenderVersion: true });
    const app1 = makeApp(migrated.d1, {
      id: 1,
      role: "admin",
      status: "active",
      displayName: "Admin",
    });
    const res1 = await app1.req("/v1/moments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentMd: "Fresh moment", media: [] }),
    });
    expect(res1.status).toBe(201);
    const created1 = (await res1.json()) as { moment: { id: number } };
    const row1 = migrated.sqlite
      .prepare("SELECT render_version FROM moments WHERE id = ?")
      .get(created1.moment.id) as { render_version: number };
    expect(row1.render_version).toBe(RENDER_VERSION);

    const legacy = setupMomentsDb({ withRenderVersion: false });
    const app2 = makeApp(legacy.d1, {
      id: 1,
      role: "admin",
      status: "active",
      displayName: "Admin",
    });
    const res2 = await app2.req("/v1/moments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentMd: "Pre-migration moment", media: [] }),
    });
    expect(res2.status).toBe(201);
  });

  test("PATCH /v1/moments/:id recompiles stale moment and translations even when contentMd is unchanged, then skips once fresh", async () => {
    const { sqlite, d1, readEpoch, now } = setupMomentsDb();
    const contentMd =
      '<span style="display:inline-flex;background:#079C48;color:#fff;border-radius:4px">Download</span>';
    const enMd =
      '<div style="position:relative"><span style="position:absolute;top:0;right:0;background:#666;color:#fff">Badge</span></div>';
    sqlite
      .prepare(
        "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, render_version, created_at, updated_at) VALUES (1, 1, ?, ?, '[]', ?, 0, ?, ?)",
      )
      .run(
        contentMd,
        '<span style="display: inline-flex; color: #fff">Download</span>',
        JSON.stringify({ en: { contentMd: enMd, renderedHtml: "<div>old</div>" } }),
        now,
        now,
      );

    const { req } = makeApp(d1, {
      id: 1,
      role: "admin",
      status: "active",
      displayName: "Admin",
    });
    const patchRes = await req("/v1/moments/1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contentMd,
        media: [],
        translations: { en: { contentMd: enMd } },
      }),
    });
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as { ok: boolean; cacheEpoch: number };
    expect(patchBody.cacheEpoch).toBeGreaterThan(1);
    const epochAfter = readEpoch();

    const updated = sqlite
      .prepare("SELECT rendered_html, translations_json, render_version FROM moments WHERE id = 1")
      .get() as { rendered_html: string; translations_json: string; render_version: number };
    expect(updated.render_version).toBe(RENDER_VERSION);
    expect(updated.rendered_html).toContain("background: #079C48");
    expect(updated.rendered_html).toContain("border-radius: 4px");
    const tr = JSON.parse(updated.translations_json) as { en?: { renderedHtml?: string } };
    expect(tr.en?.renderedHtml).toContain("position: relative");
    expect(tr.en?.renderedHtml).toContain("position: absolute");

    // Subsequent identical PATCH is a no-op once render_version is current
    const noopRes = await req("/v1/moments/1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contentMd,
        media: [],
        translations: { en: { contentMd: enMd } },
      }),
    });
    expect(noopRes.status).toBe(200);
    expect(((await noopRes.json()) as { cacheEpoch: number }).cacheEpoch).toBe(0);
    expect(readEpoch()).toBe(epochAfter);
  });

  test("stale-renders rerender restores #849 inline button & positioning CSS, enforces ownership, forwards hooks, and bumps cache epoch", async () => {
    const { sqlite, d1, readEpoch, now } = setupMomentsDb();
    const buttonMd =
      '<div style="position:relative;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;"><div style="position:absolute;top:0;right:0;background:#666;color:#fff;border-bottom-left-radius:8px;">Note</div><span style="display:inline-flex;align-items:center;gap:4px;background:#079C48;color:#fff;border-radius:4px;padding:4px 10px;">Download</span> TOKEN</div>';
    sqlite
      .prepare(
        "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, render_version, created_at, updated_at) VALUES (1, 1, ?, ?, '[]', '{}', 0, ?, ?), (2, 2, 'Author old', '<p>old</p>', '[]', '{}', 1, ?, ?), (3, 1, 'Fresh', '<p>fresh</p>', '[]', '{}', ?, ?, ?)",
      )
      .run(
        buttonMd,
        '<span style="display: inline-flex; color: #fff; padding: 4px 10px">Download</span>',
        now,
        now,
        now,
        now,
        RENDER_VERSION,
        now,
        now,
      );

    const hooks: MarkdownPluginHooks = {
      afterRender: [(html) => html.replace("TOKEN", "HOOK_APPLIED")],
    };
    const adminApp = makeApp(
      d1,
      { id: 1, role: "admin", status: "active", displayName: "Admin" },
      () => hooks,
    );
    const authorApp = makeApp(
      d1,
      { id: 2, role: "author", status: "active", displayName: "Author" },
      () => hooks,
    );

    const adminSummary = (await (
      await adminApp.req("/v1/admin/moments/stale-renders?summaryOnly=1")
    ).json()) as {
      items: unknown[];
      outdatedCount: number;
      minCachedVersion: number;
      currentRenderVersion: number;
    };
    expect(adminSummary).toEqual({
      items: [],
      outdatedCount: 2,
      minCachedVersion: 0,
      currentRenderVersion: RENDER_VERSION,
    });

    const authorSummary = (await (
      await authorApp.req("/v1/admin/moments/stale-renders?summaryOnly=1")
    ).json()) as { outdatedCount: number; minCachedVersion: number };
    expect(authorSummary.outdatedCount).toBe(1);
    expect(authorSummary.minCachedVersion).toBe(1);

    const authorList = (await (await authorApp.req("/v1/admin/moments/stale-renders")).json()) as {
      items: Array<{ id: number; authorId: number }>;
    };
    expect(authorList.items.map((i) => i.id)).toEqual([2]);

    // Author rerender only updates their own moment (id=2)
    const authorRerender = (await (
      await authorApp.req("/v1/admin/moments/stale-renders/rerender", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ batchSize: 10 }),
      })
    ).json()) as { processed: number; failed: number; remaining: number; cacheEpoch?: number };
    expect(authorRerender.processed).toBe(1);
    expect(authorRerender.remaining).toBe(0);
    expect(authorRerender.cacheEpoch).toBeGreaterThan(1);
    const epochAfterAuthor = readEpoch();

    // Admin rerender restores #849 button CSS and applies markdownHooks on id=1
    const adminRerender = (await (
      await adminApp.req("/v1/admin/moments/stale-renders/rerender", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ batchSize: 1 }),
      })
    ).json()) as { processed: number; failed: number; remaining: number; cacheEpoch?: number };
    expect(adminRerender.processed).toBe(1);
    expect(adminRerender.remaining).toBe(0);
    expect(adminRerender.cacheEpoch).toBeGreaterThan(epochAfterAuthor);

    const row1 = sqlite
      .prepare("SELECT rendered_html, render_version FROM moments WHERE id = 1")
      .get() as { rendered_html: string; render_version: number };
    expect(row1.render_version).toBe(RENDER_VERSION);
    expect(row1.rendered_html).toContain("background: #079C48");
    expect(row1.rendered_html).toContain("border-radius: 4px");
    expect(row1.rendered_html).toContain("position: relative");
    expect(row1.rendered_html).toContain("position: absolute");
    expect(row1.rendered_html).toContain("HOOK_APPLIED");
  });

  test("pre-migration DB degrades GET /stale-renders to 200 migrationRequired and POST /rerender to 409", async () => {
    const { d1 } = setupMomentsDb({ withRenderVersion: false });
    const { req } = makeApp(d1, {
      id: 1,
      role: "admin",
      status: "active",
      displayName: "Admin",
    });

    const getRes = await req("/v1/admin/moments/stale-renders?summaryOnly=1");
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({
      items: [],
      currentRenderVersion: RENDER_VERSION,
      outdatedCount: 0,
      minCachedVersion: null,
      migrationRequired: true,
    });

    const postRes = await req("/v1/admin/moments/stale-renders/rerender", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(postRes.status).toBe(409);

    const notices: CacheNoticeDTO[] = [];
    await collectMomentsCacheNotices({ db: d1 as unknown as RinD1Database, notices });
    expect(notices).toHaveLength(0);
  });

  test("collectMomentsCacheNotices surfaces notice, suppresses during active job, and degrades when table is missing", async () => {
    const missingDb = createSqliteD1Mock(new Database(":memory:")) as unknown as D1Database;
    const emptyNotices: CacheNoticeDTO[] = [];
    await collectMomentsCacheNotices({
      db: missingDb as unknown as RinD1Database,
      notices: emptyNotices,
    });
    expect(emptyNotices).toHaveLength(0);

    const { sqlite, d1, now } = setupMomentsDb();
    sqlite
      .prepare(
        "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, render_version, created_at, updated_at) VALUES (1, 1, 'Old', '<p>old</p>', '[]', '{}', 0, ?, ?), (2, 1, 'Old 2', '<p>old2</p>', '[]', '{}', 1, ?, ?)",
      )
      .run(now, now, now, now);

    const notices: CacheNoticeDTO[] = [];
    await collectMomentsCacheNotices({ db: d1 as unknown as RinD1Database, notices });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.id).toBe("moments:stale-renders");
    expect(notices[0]!.pluginId).toBe("moments");
    expect(notices[0]!.params).toEqual({ count: 2 });
    expect(notices[0]!.action?.endpoint).toBe(
      "/api/v1/admin/moments/stale-renders/rerender?background=1",
    );

    await createBackgroundJob(d1, {
      type: RERENDER_STALE_MOMENTS_TASK,
      pluginId: "moments",
      dedupeKey: RERENDER_STALE_MOMENTS_TASK,
      total: 2,
      status: "running",
    });
    const suppressed: CacheNoticeDTO[] = [];
    await collectMomentsCacheNotices({ db: d1 as unknown as RinD1Database, notices: suppressed });
    expect(suppressed).toHaveLength(0);
  });

  test("handleRerenderStaleMomentsTask chains chunks, tracks progress, emits moments cacheScope, and honors cancellation", async () => {
    const { sqlite, d1, now } = setupMomentsDb();
    sqlite
      .prepare(
        "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, render_version, created_at, updated_at) VALUES (1, 1, '# One', '<p>old</p>', '[]', ?, 0, ?, ?), (2, 1, '# Two', '<p>old</p>', '[]', '{}', 0, ?, ?)",
      )
      .run(
        JSON.stringify({ en: { contentMd: "**EN**", renderedHtml: "old" } }),
        now,
        now,
        now,
        now,
      );

    const sent: unknown[] = [];
    const env = {
      DB: d1,
      TASK_QUEUE: {
        send: async (msg: unknown) => {
          sent.push(msg);
        },
      },
    } as unknown as RinEnv;

    const job = (await createBackgroundJob(d1, {
      type: RERENDER_STALE_MOMENTS_TASK,
      pluginId: "moments",
      dedupeKey: RERENDER_STALE_MOMENTS_TASK,
      total: 2,
      status: "running",
    }))!;

    let propagatedScope: string | null | undefined;
    const makeCtx = (): QueueTaskContext => ({
      db: d1 as unknown as RinD1Database,
      env: env as unknown as Record<string, unknown>,
      attempts: 1,
      isFinalAttempt: true,
      job: createQueueTaskJobHandle(d1, job.id, job.generation, (info) => {
        if (info.cacheScope) propagatedScope = info.cacheScope;
      }),
    });

    await handleRerenderStaleMomentsTask(
      { targetVersion: RENDER_VERSION, batchSize: 1, hadProcessed: false },
      makeCtx(),
    );
    expect(sent).toHaveLength(1);
    const chained = sent[0] as { type: string; data: Record<string, unknown> };
    expect(chained.type).toBe(RERENDER_STALE_MOMENTS_TASK);
    expect(chained.data.hadProcessed).toBe(true);
    expect(propagatedScope).toBeUndefined();

    await handleRerenderStaleMomentsTask(chained.data, makeCtx());
    expect(propagatedScope).toBe("moments");

    const finished = await getJobById(d1, job.id);
    expect(finished?.status).toBe("completed");
    expect(finished?.completed).toBe(2);

    const row1 = sqlite
      .prepare("SELECT rendered_html, translations_json, render_version FROM moments WHERE id = 1")
      .get() as { rendered_html: string; translations_json: string; render_version: number };
    expect(row1.render_version).toBe(RENDER_VERSION);
    expect(row1.rendered_html).toContain("<h1");
    expect(JSON.parse(row1.translations_json).en?.renderedHtml).toContain("<strong>EN</strong>");

    // Cancelled job exits without mutating stale rows
    sqlite.prepare("UPDATE moments SET render_version = 0 WHERE id = 2").run();
    const cancelJob = (await createBackgroundJob(d1, {
      type: RERENDER_STALE_MOMENTS_TASK,
      pluginId: "moments",
      dedupeKey: RERENDER_STALE_MOMENTS_TASK,
      total: 1,
      status: "running",
    }))!;
    await cancelBackgroundJob(d1, cancelJob.id);
    await handleRerenderStaleMomentsTask(
      { targetVersion: RENDER_VERSION, batchSize: 5 },
      {
        db: d1 as unknown as RinD1Database,
        env: env as unknown as Record<string, unknown>,
        attempts: 1,
        isFinalAttempt: true,
        job: createQueueTaskJobHandle(d1, cancelJob.id, cancelJob.generation, () => {}),
      },
    );
    const row2 = sqlite.prepare("SELECT render_version FROM moments WHERE id = 2").get() as {
      render_version: number;
    };
    expect(row2.render_version).toBe(0);
  });

  test("moments:compile queue handler writes RENDER_VERSION and falls back cleanly before migration", async () => {
    const handlers = new Map<
      string,
      (data: Record<string, unknown>, ctx: QueueTaskContext) => Promise<void>
    >();
    type FakeCtx = {
      require: (name: string) => unknown;
      inject: (_deps: string[], fn: (subCtx: FakeCtx) => void) => void;
      on: () => () => void;
      onDispose: () => void;
      emit: { parallel: () => Promise<void> };
    };
    const fakeCtx: FakeCtx = {
      require: (name: string) => {
        if (name === "router") return { lazy: () => () => {} };
        if (name === "queue") {
          return {
            register: (
              type: string,
              fn: (data: Record<string, unknown>, ctx: QueueTaskContext) => Promise<void>,
            ) => {
              handlers.set(type, fn);
              return () => {};
            },
          };
        }
        return {};
      },
      inject: (deps: string[], fn: (subCtx: FakeCtx) => void) => {
        if (deps.includes("queue")) fn(fakeCtx);
      },
      on: () => () => {},
      onDispose: () => {},
      emit: { parallel: async () => {} },
    };
    momentsServerPlugin.apply(fakeCtx as never, {} as never);
    const compileHandler = handlers.get("moments:compile")!;
    expect(compileHandler).toBeDefined();

    const migrated = setupMomentsDb({ withRenderVersion: true });
    migrated.sqlite
      .prepare(
        "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, render_version, created_at, updated_at) VALUES (1, 1, '**Hi**', '', '[]', '{}', 0, ?, ?)",
      )
      .run(migrated.now, migrated.now);
    await compileHandler(
      { momentId: 1 },
      { db: migrated.d1 as unknown as RinD1Database, env: {}, attempts: 1, isFinalAttempt: true },
    );
    const row = migrated.sqlite
      .prepare("SELECT rendered_html, render_version FROM moments WHERE id = 1")
      .get() as { rendered_html: string; render_version: number };
    expect(row.rendered_html).toContain("<strong>Hi</strong>");
    expect(row.render_version).toBe(RENDER_VERSION);

    const legacy = setupMomentsDb({ withRenderVersion: false });
    legacy.sqlite
      .prepare(
        "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, created_at, updated_at) VALUES (1, 1, '**Legacy**', '', '[]', '{}', ?, ?)",
      )
      .run(legacy.now, legacy.now);
    await compileHandler(
      { momentId: 1 },
      { db: legacy.d1 as unknown as RinD1Database, env: {}, attempts: 1, isFinalAttempt: true },
    );
    const legacyRow = legacy.sqlite
      .prepare("SELECT rendered_html FROM moments WHERE id = 1")
      .get() as { rendered_html: string };
    expect(legacyRow.rendered_html).toContain("<strong>Legacy</strong>");

    // Malformed translations_json must not advance render_version to RENDER_VERSION.
    const bad = setupMomentsDb({ withRenderVersion: true });
    bad.sqlite
      .prepare(
        "INSERT INTO moments (id, author_id, content_md, rendered_html, media_json, translations_json, render_version, created_at, updated_at) VALUES (2, 1, '**Still compiles**', '', '[]', '{not-json', 0, ?, ?)",
      )
      .run(bad.now, bad.now);
    const origErr = console.error;
    console.error = () => {};
    try {
      await compileHandler(
        { momentId: 2 },
        { db: bad.d1 as unknown as RinD1Database, env: {}, attempts: 1, isFinalAttempt: true },
      );
    } finally {
      console.error = origErr;
    }
    const badRow = bad.sqlite
      .prepare("SELECT rendered_html, translations_json, render_version FROM moments WHERE id = 2")
      .get() as { rendered_html: string; translations_json: string; render_version: number };
    expect(badRow.rendered_html).toContain("<strong>Still compiles</strong>");
    expect(badRow.translations_json).toBe("{not-json");
    expect(badRow.render_version).toBe(0);
  });
});
