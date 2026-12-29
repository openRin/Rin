import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { CacheNoticeDTO, RinD1Database } from "@openrin/contracts";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { RENDER_VERSION } from "@openrin/markdown/edge";
import type { QueueTaskContext } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import {
  cancelBackgroundJob,
  createBackgroundJob,
  createQueueTaskJobHandle,
  getJobById,
} from "@openrin/server/task-manager";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { cancelAuthorizedTranslateBackgroundJob } from "../ai/translate-job.ts";
import {
  collectEntriesCacheNotices,
  handleRerenderStaleTask,
  RERENDER_STALE_TASK,
} from "../server/stale-renders-worker.ts";

function createTestEntriesDb() {
  const sqlite = new Database(":memory:");
  for (const mig of BUNDLED_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  sqlite.exec(`
    CREATE TABLE entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL DEFAULT 'post',
      status TEXT NOT NULL DEFAULT 'published',
      listed INTEGER NOT NULL DEFAULT 1,
      author_id INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE entry_translations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL,
      locale TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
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
    INSERT INTO entries (id, slug, status) VALUES (1, 'p1', 'published'), (2, 'p2', 'published');
    INSERT INTO entry_translations (entry_id, locale, title, content_md, render_version) VALUES
      (1, 'en', 'Post 1', '# Hello 1', 1),
      (2, 'en', 'Post 2', '# Hello 2', 1);
  `);
  return { sqlite, db: createSqliteD1Mock(sqlite) as unknown as D1Database };
}

describe("entries stale-renders background queue", () => {
  test("collectEntriesCacheNotices reports stale renders and suppresses when job is active", async () => {
    const { db } = createTestEntriesDb();
    const notices: CacheNoticeDTO[] = [];
    await collectEntriesCacheNotices({ db: db as unknown as RinD1Database, notices });
    expect(notices).toHaveLength(1);
    expect(notices[0]!.id).toBe("entries:stale-renders");
    expect(notices[0]!.title).toBe("adminEntries.staleRendersTitle");
    expect(notices[0]!.description).toBe("adminEntries.staleRendersDesc");
    expect(notices[0]!.params).toEqual({ count: 2 });
    expect(notices[0]!.action?.label).toBe("adminEntries.staleRendersAction");
    expect(notices[0]!.action?.endpoint).toBe(
      "/api/v1/admin/entries/stale-renders/rerender?background=1",
    );

    await createBackgroundJob(db, {
      type: RERENDER_STALE_TASK,
      pluginId: "entries",
      dedupeKey: RERENDER_STALE_TASK,
      total: 2,
      status: "running",
    });

    const notices2: CacheNoticeDTO[] = [];
    await collectEntriesCacheNotices({ db: db as unknown as RinD1Database, notices: notices2 });
    expect(notices2).toHaveLength(0);
  });

  test("handleRerenderStaleTask chains chunks, updates progress, propagates full scope, and honors cancel", async () => {
    const { sqlite, db } = createTestEntriesDb();
    const sent: unknown[] = [];
    const env = {
      DB: db,
      TASK_QUEUE: {
        send: async (msg: unknown) => {
          sent.push(msg);
        },
      },
    } as unknown as RinEnv;

    const job = (await createBackgroundJob(db, {
      type: RERENDER_STALE_TASK,
      pluginId: "entries",
      dedupeKey: RERENDER_STALE_TASK,
      total: 2,
      status: "running",
    }))!;

    let propagatedScope: string | null | undefined;
    const makeCtx = (): QueueTaskContext => ({
      db: db as unknown as RinD1Database,
      env: env as unknown as Record<string, unknown>,
      attempts: 1,
      isFinalAttempt: true,
      job: createQueueTaskJobHandle(db, job.id, job.generation, (info) => {
        if (info.cacheScope) propagatedScope = info.cacheScope;
      }),
    });

    // Chunk 1 processes 1 item and self-chains next chunk
    await handleRerenderStaleTask(
      { targetVersion: RENDER_VERSION, batchSize: 1, hadPublished: false },
      makeCtx(),
    );
    expect(sent).toHaveLength(1);
    const midJob = await getJobById(db, job.id);
    expect(midJob?.completed).toBe(1);
    expect(midJob?.status).toBe("running");

    // Chunk 2 processes remaining item, completes job, and propagates cacheScope: "full"
    await handleRerenderStaleTask(
      { targetVersion: RENDER_VERSION, batchSize: 1, hadPublished: true },
      makeCtx(),
    );
    expect(sent).toHaveLength(1);
    const doneJob = await getJobById(db, job.id);
    expect(doneJob?.status).toBe("completed");
    expect(doneJob?.completed).toBe(2);
    expect(propagatedScope).toBe("full");

    // Reset one translation and verify cancelled job exits without processing
    sqlite.exec("UPDATE entry_translations SET render_version = 1 WHERE entry_id = 1");
    const cancelledJob = (await createBackgroundJob(db, {
      type: RERENDER_STALE_TASK,
      pluginId: "entries",
      dedupeKey: RERENDER_STALE_TASK,
      total: 1,
      status: "running",
    }))!;
    await cancelBackgroundJob(db, cancelledJob.id);
    await handleRerenderStaleTask(
      { targetVersion: RENDER_VERSION, batchSize: 1, hadPublished: false },
      {
        db: db as unknown as RinD1Database,
        env: env as unknown as Record<string, unknown>,
        attempts: 1,
        isFinalAttempt: true,
        job: createQueueTaskJobHandle(db, cancelledJob.id, cancelledJob.generation, () => {}),
      },
    );
    const row = sqlite
      .query("SELECT render_version FROM entry_translations WHERE entry_id = 1")
      .get() as { render_version: number };
    expect(row.render_version).toBe(1);

    // High targetVersion is clamped to RENDER_VERSION (no infinite self-enqueue loop)
    sent.length = 0;
    const clampJob = (await createBackgroundJob(db, {
      type: RERENDER_STALE_TASK,
      pluginId: "entries",
      total: 1,
      status: "running",
    }))!;
    await handleRerenderStaleTask(
      { targetVersion: 9999, batchSize: 10, hadPublished: false },
      {
        db: db as unknown as RinD1Database,
        env: env as unknown as Record<string, unknown>,
        attempts: 1,
        isFinalAttempt: true,
        job: createQueueTaskJobHandle(db, clampJob.id, clampJob.generation, () => {}),
      },
    );
    expect(sent).toHaveLength(0);

    // Non-admin author cannot cancel another user's or non-translate background job
    const mirrorJob = (await createBackgroundJob(db, {
      type: "mirror:sync",
      pluginId: "r2-mirror",
      total: 1,
      status: "running",
      createdBy: 1,
    }))!;
    const otherTranslateJob = (await createBackgroundJob(db, {
      type: "ai-translate-entry",
      pluginId: "entries",
      total: 1,
      status: "running",
      createdBy: 1,
    }))!;
    await cancelAuthorizedTranslateBackgroundJob(db, mirrorJob.id, { id: 2, isAny: false });
    await cancelAuthorizedTranslateBackgroundJob(db, otherTranslateJob.id, { id: 2, isAny: false });
    expect((await getJobById(db, mirrorJob.id))?.status).toBe("running");
    expect((await getJobById(db, otherTranslateJob.id))?.status).toBe("running");
    await cancelAuthorizedTranslateBackgroundJob(db, otherTranslateJob.id, { id: 1, isAny: false });
    expect((await getJobById(db, otherTranslateJob.id))?.status).toBe("cancelled");
  });
});
