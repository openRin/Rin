import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import * as taskManagerMod from "@openrin/server/task-manager";
import * as taskJobMod from "../mirror/task-job-sync.ts";
import * as mirrorMod from "../server/mirror.ts";
import { processMirrorSyncMessages } from "../server/mirror-queue.ts";

const ORIGIN_A = "https://a.example.com";
const ORIGIN_B = "https://b.example.com";
const ORIGIN_C = "https://c.example.com";
const QUOTA_ERR = new Error(
  "D1_ERROR: Your account has exceeded D1's free tier daily row write limit.",
);
const NON_QUOTA_ERR = new Error("D1_ERROR: temporary overload");

type JobDto = NonNullable<Awaited<ReturnType<typeof taskManagerMod.getJobById>>>;
type DispatchResult = Awaited<ReturnType<typeof mirrorMod.dispatchMirrorSyncChunked>>;

const activeSpies: Array<{ mockRestore(): void }> = [];

function track<T extends object, K extends keyof T>(obj: T, key: K) {
  const s = spyOn(obj, key);
  activeSpies.push(s);
  return s;
}

afterEach(() => {
  while (activeSpies.length > 0) {
    activeSpies.pop()?.mockRestore();
  }
});

function makeJob(overrides: Partial<JobDto> = {}): JobDto {
  return {
    id: "job-1",
    type: "mirror:sync",
    pluginId: "r2-mirror",
    title: "Mirror sync",
    status: "queued",
    phase: "queued",
    permission: "manage",
    createdBy: null,
    dedupeKey: null,
    generation: 1,
    total: 0,
    completed: 0,
    skipped: 0,
    failed: 0,
    retryable: true,
    meta: {},
    errors: [],
    lastError: null,
    cacheScope: null,
    runAfter: null,
    startedAt: null,
    finishedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeMessage(opts: { body?: unknown; attempts?: number } = {}) {
  const raw: { body: unknown; attempts?: number; ack: () => void; retry: () => void } = {
    body: opts.body,
    ack() {},
    retry() {},
  };
  if (opts.attempts !== undefined) raw.attempts = opts.attempts;
  const ack = track(raw, "ack").mockImplementation(() => {});
  const retry = track(raw, "retry").mockImplementation(() => {});
  return { msg: raw as unknown as Message<unknown>, ack, retry };
}

function mirrorBody(
  data: Record<string, unknown>,
  job?: { id: string; generation?: number },
): Record<string, unknown> {
  return {
    type: "mirror:sync",
    data,
    ...(job ? { _job: job } : {}),
  };
}

function setup(opts: { withDb?: boolean; siteOrigin?: string } = {}) {
  const consoleErrSpy = track(console, "error").mockImplementation(() => {});
  const dbObj = { prepare(_sql: string) {} };
  const prepareSpy = track(dbObj, "prepare").mockImplementation(() => {
    throw new Error("unexpected direct D1 prepare call");
  });
  const db = dbObj as unknown as D1Database;

  const dispatchSpy = track(mirrorMod, "dispatchMirrorSyncChunked").mockImplementation(
    async () =>
      ({
        queued: false,
        written: 0,
        total: 0,
        deleted: 0,
        purged: 0,
        durationMs: 0,
      }) as unknown as DispatchResult,
  );
  const finishSpy = track(taskJobMod, "finishMirrorTaskIfLive").mockResolvedValue(undefined);
  const getJobSpy = track(taskManagerMod, "getJobById").mockResolvedValue(null);
  const markRunningSpy = track(taskManagerMod, "markJobRunning").mockResolvedValue(undefined);

  const env = {
    ...(opts.withDb === false ? {} : { DB: db }),
    ...(opts.siteOrigin !== undefined ? { SITE_ORIGIN: opts.siteOrigin } : {}),
  } as unknown as RinEnv;

  const liveJobsById = (jobs: JobDto[]) => {
    getJobSpy.mockImplementation(async (_db, id) => jobs.find((j) => j.id === id) ?? null);
  };

  return {
    db,
    env,
    consoleErrSpy,
    prepareSpy,
    dispatchSpy,
    finishSpy,
    getJobSpy,
    markRunningSpy,
    liveJobsById,
  };
}

describe("mirror-queue invariants (Spec)", () => {
  test("Empty message batch does nothing", async () => {
    const h = setup();
    await processMirrorSyncMessages([], h.env);
    expect(h.dispatchSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(h.getJobSpy).not.toHaveBeenCalled();
    expect(h.markRunningSpy).not.toHaveBeenCalled();
    expect(h.prepareSpy).not.toHaveBeenCalled();
  });

  test("Missing origin acks without dispatching or touching DB", async () => {
    const h = setup();
    const cases = [
      {
        body: mirrorBody({ origin: "   ", paths: ["/a"] }, { id: "j1", generation: 1 }),
        siteOrigin: "  ",
      },
      { body: mirrorBody({ paths: ["/a"] }, { id: "j2", generation: 1 }), siteOrigin: undefined },
      { body: null, siteOrigin: "" },
    ];
    for (const c of cases) {
      const env = {
        DB: h.db,
        ...(c.siteOrigin !== undefined ? { SITE_ORIGIN: c.siteOrigin } : {}),
      } as unknown as RinEnv;
      const m = makeMessage({ body: c.body });
      await processMirrorSyncMessages([m.msg], env);
      expect(m.ack).toHaveBeenCalledTimes(1);
      expect(m.retry).not.toHaveBeenCalled();
    }
    expect(h.dispatchSpy).not.toHaveBeenCalled();
    expect(h.getJobSpy).not.toHaveBeenCalled();
    expect(h.markRunningSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(h.prepareSpy).not.toHaveBeenCalled();
  });

  test("Origin trimming and fallback to env.SITE_ORIGIN", async () => {
    const fallback = "https://fallback.example.com";
    const h = setup({ siteOrigin: `  ${fallback}  ` });
    const m1 = makeMessage({ body: mirrorBody({ origin: `  ${ORIGIN_A}  `, paths: ["/a"] }) });
    const m2 = makeMessage({ body: mirrorBody({ origin: "   ", paths: ["/b"] }) });
    await processMirrorSyncMessages([m1.msg, m2.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(2);
    expect(h.dispatchSpy.mock.calls[0]?.[1]).toBe(ORIGIN_A);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({ scope: "deps", paths: ["/a"] });
    expect(h.dispatchSpy.mock.calls[1]?.[1]).toBe(fallback);
    expect(h.dispatchSpy.mock.calls[1]?.[2]).toEqual({ scope: "deps", paths: ["/b"] });
    expect(m1.ack).toHaveBeenCalledTimes(1);
    expect(m2.ack).toHaveBeenCalledTimes(1);
  });

  test("Null/empty body acks cleanly when no SITE_ORIGIN or empty paths", async () => {
    const h = setup();
    const nullNoOrigin = makeMessage({ body: null });
    await processMirrorSyncMessages([nullNoOrigin.msg], h.env);
    expect(nullNoOrigin.ack).toHaveBeenCalledTimes(1);
    expect(nullNoOrigin.retry).not.toHaveBeenCalled();

    const envWithOrigin = { DB: h.db, SITE_ORIGIN: ORIGIN_A } as unknown as RinEnv;
    const emptyBody = makeMessage({ body: {} });
    const emptyPaths = makeMessage({ body: { data: { paths: [] } } });
    const nullBodyWithOrigin = makeMessage({ body: null });
    await processMirrorSyncMessages(
      [emptyBody.msg, emptyPaths.msg, nullBodyWithOrigin.msg],
      envWithOrigin,
    );
    for (const m of [emptyBody, emptyPaths, nullBodyWithOrigin]) {
      expect(m.ack).toHaveBeenCalledTimes(1);
      expect(m.retry).not.toHaveBeenCalled();
    }
    expect(h.dispatchSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(h.getJobSpy).not.toHaveBeenCalled();
  });

  test("Empty-path non-full message acks without dispatching; live jobId finishes completed", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "job-empty", generation: 2, status: "queued" })]);
    const noJob = makeMessage({ body: mirrorBody({ origin: ORIGIN_A, paths: [] }) });
    const withJob = makeMessage({
      body: mirrorBody(
        { origin: ORIGIN_A, scope: "deps", paths: [] },
        { id: "job-empty", generation: 2 },
      ),
    });
    await processMirrorSyncMessages([noJob.msg, withJob.msg], h.env);

    expect(h.dispatchSpy).not.toHaveBeenCalled();
    expect(noJob.ack).toHaveBeenCalledTimes(1);
    expect(withJob.ack).toHaveBeenCalledTimes(1);
    expect(noJob.retry).not.toHaveBeenCalled();
    expect(withJob.retry).not.toHaveBeenCalled();
    expect(h.markRunningSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy).toHaveBeenCalledWith(h.db, "job-empty", 2, "completed");
  });

  test("Empty-path non-full message with D1 quota error on finish acks cleanly (does not retry)", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "job-q", generation: 1 })]);
    h.finishSpy.mockRejectedValueOnce(QUOTA_ERR);
    const m = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: [] }, { id: "job-q", generation: 1 }),
    });
    await processMirrorSyncMessages([m.msg], h.env);

    expect(h.dispatchSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).toHaveBeenCalledTimes(1);
    expect(m.ack).toHaveBeenCalledTimes(1);
    expect(m.retry).not.toHaveBeenCalled();
  });

  test("Empty-path non-full message with non-quota error on finish retries (does not ack)", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "job-r", generation: 4 })]);
    h.finishSpy.mockRejectedValueOnce(NON_QUOTA_ERR);
    const m = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: [] }, { id: "job-r", generation: 4 }),
    });
    await processMirrorSyncMessages([m.msg], h.env);

    expect(h.dispatchSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).toHaveBeenCalledTimes(1);
    expect(m.retry).toHaveBeenCalledTimes(1);
    expect(m.ack).not.toHaveBeenCalled();
  });

  test("Stale/terminal envelope acks and skips dispatch and markJobRunning", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "j-cancelled", status: "cancelled", generation: 1 }),
      makeJob({ id: "j-completed", status: "completed", generation: 1 }),
      makeJob({ id: "j-failed", status: "failed", generation: 1 }),
      makeJob({ id: "j-stale", status: "queued", generation: 5 }),
    ]);
    const msgs = [
      makeMessage({
        body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "j-cancelled", generation: 1 }),
      }),
      makeMessage({
        body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "j-completed", generation: 1 }),
      }),
      makeMessage({
        body: mirrorBody({ origin: ORIGIN_A, paths: ["/c"] }, { id: "j-failed", generation: 1 }),
      }),
      makeMessage({
        body: mirrorBody({ origin: ORIGIN_A, paths: ["/d"] }, { id: "j-stale", generation: 2 }),
      }),
    ];
    await processMirrorSyncMessages(
      msgs.map((m) => m.msg),
      h.env,
    );
    for (const m of msgs) {
      expect(m.ack).toHaveBeenCalledTimes(1);
      expect(m.retry).not.toHaveBeenCalled();
    }
    expect(h.dispatchSpy).not.toHaveBeenCalled();
    expect(h.markRunningSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).not.toHaveBeenCalled();
  });

  test("Live envelope passes generation to the publisher claim and merges filtered meta.paths", async () => {
    const h = setup();
    const statuses: Array<JobDto["status"]> = ["scheduled", "queued", "running"];
    const origins = [ORIGIN_A, ORIGIN_B, ORIGIN_C];
    const jobs = statuses.map((status, i) =>
      makeJob({
        id: `j-live-${i}`,
        status,
        generation: i + 3,
        meta: { paths: ["/meta-a", "", 42, null, "/meta-b", false] },
      }),
    );
    h.liveJobsById(jobs);
    const msgs = jobs.map((job, i) =>
      makeMessage({
        body: mirrorBody(
          { origin: origins[i], scope: "deps", paths: ["/data-a"] },
          { id: job.id, generation: job.generation },
        ),
      }),
    );
    await processMirrorSyncMessages(
      msgs.map((m) => m.msg),
      h.env,
    );

    expect(h.dispatchSpy).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 3; i++) {
      expect(h.markRunningSpy).not.toHaveBeenCalled();
      expect(h.dispatchSpy.mock.calls[i]?.[1]).toBe(origins[i]);
      expect(h.dispatchSpy.mock.calls[i]?.[2]).toEqual({
        scope: "deps",
        paths: ["/data-a", "/meta-a", "/meta-b"],
      });
      expect(h.dispatchSpy.mock.calls[i]?.[3]).toMatchObject({
        taskJobId: jobs[i]!.id,
        taskGeneration: jobs[i]!.generation,
      });
      expect(msgs[i]!.ack).toHaveBeenCalledTimes(1);
      expect(msgs[i]!.retry).not.toHaveBeenCalled();
    }
  });

  test("Missing DB or missing _job.id passes through envJob fields without DB calls", async () => {
    const h = setup();
    const noDbEnv = { SITE_ORIGIN: ORIGIN_A } as unknown as RinEnv;
    const withJobNoDb = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "job-nodb", generation: 7 }),
    });
    await processMirrorSyncMessages([withJobNoDb.msg], noDbEnv);
    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[3]).toMatchObject({
      taskJobId: "job-nodb",
      taskGeneration: 7,
    });

    h.dispatchSpy.mockClear();
    const emptyIdJob = makeMessage({
      body: { ...mirrorBody({ origin: ORIGIN_A, paths: ["/b"] }), _job: { id: "", generation: 5 } },
    });
    const noJobEnv = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/c"] }),
    });
    await processMirrorSyncMessages([emptyIdJob.msg, noJobEnv.msg], h.env);
    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({ scope: "deps", paths: ["/b", "/c"] });
    expect(h.dispatchSpy.mock.calls[0]?.[3]?.taskJobId).toBeFalsy();
    expect(h.getJobSpy).not.toHaveBeenCalled();
    expect(h.markRunningSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(h.prepareSpy).not.toHaveBeenCalled();
    expect(withJobNoDb.ack).toHaveBeenCalledTimes(1);
    expect(emptyIdJob.ack).toHaveBeenCalledTimes(1);
    expect(noJobEnv.ack).toHaveBeenCalledTimes(1);
  });

  test("Job not found in DB (null from getJobById) proceeds without jobId/generation", async () => {
    const h = setup();
    h.getJobSpy.mockResolvedValue(null);
    const m = makeMessage({
      body: mirrorBody(
        { origin: ORIGIN_A, scope: "deps", paths: ["/a"] },
        { id: "missing-job", generation: 9 },
      ),
    });
    await processMirrorSyncMessages([m.msg], h.env);

    expect(h.getJobSpy).toHaveBeenCalledTimes(1);
    expect(h.markRunningSpy).not.toHaveBeenCalled();
    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[3]).toEqual({
      d1Bookmark: undefined,
      trackProgress: undefined,
      startedAt: undefined,
      taskJobId: undefined,
      taskGeneration: undefined,
    });
    expect(m.ack).toHaveBeenCalledTimes(1);
    expect(m.retry).not.toHaveBeenCalled();
  });

  test("D1 quota error resolving task envelope acks message without retrying or dispatching", async () => {
    const h = setup();
    h.getJobSpy.mockRejectedValueOnce(QUOTA_ERR);
    const m = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "job-quota", generation: 1 }),
    });
    await processMirrorSyncMessages([m.msg], h.env);

    expect(m.ack).toHaveBeenCalledTimes(1);
    expect(m.retry).not.toHaveBeenCalled();
    expect(h.dispatchSpy).not.toHaveBeenCalled();
    expect(h.markRunningSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).not.toHaveBeenCalled();
  });

  test("Non-quota error resolving task envelope retries message without acking or dispatching", async () => {
    const h = setup();
    h.getJobSpy.mockRejectedValueOnce(new Error("database is locked"));
    const m = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "job-err", generation: 1 }),
    });
    await processMirrorSyncMessages([m.msg], h.env);

    expect(m.retry).toHaveBeenCalledTimes(1);
    expect(m.ack).not.toHaveBeenCalled();
    expect(h.dispatchSpy).not.toHaveBeenCalled();
    expect(h.markRunningSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).not.toHaveBeenCalled();
  });

  test("Full promotion via scope/tier does one full dispatch per origin", async () => {
    const h = setup();
    const triggers: Array<Record<string, unknown>> = [{ scope: "full" }, { tier: "full" }];
    for (const trigger of triggers) {
      h.dispatchSpy.mockClear();
      h.finishSpy.mockClear();
      const mDeps1 = makeMessage({ body: mirrorBody({ origin: ORIGIN_B, paths: ["/a"] }) });
      const mFullTrigger = makeMessage({
        body: mirrorBody({ origin: ORIGIN_B, paths: ["/ignored"], ...trigger }),
      });
      const mDeps2 = makeMessage({ body: mirrorBody({ origin: ORIGIN_B, paths: ["/c"] }) });
      await processMirrorSyncMessages([mDeps1.msg, mFullTrigger.msg, mDeps2.msg], h.env);

      expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
      expect(h.dispatchSpy.mock.calls[0]?.[1]).toBe(ORIGIN_B);
      expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({ scope: "full", tier: "full" });
      for (const m of [mDeps1, mFullTrigger, mDeps2]) {
        expect(m.ack).toHaveBeenCalledTimes(1);
        expect(m.retry).not.toHaveBeenCalled();
      }
    }
  });

  test("queued dispatch keeps absorbed generations live until publication", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "a" }), makeJob({ id: "b", generation: 3 })]);
    h.dispatchSpy.mockResolvedValueOnce({ queued: true, total: 8, written: 0 });
    const first = makeMessage({
      body: mirrorBody(
        { origin: ORIGIN_A, structuralTables: ["entries"] },
        { id: "a", generation: 1 },
      ),
    });
    const second = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/b"] }, { id: "b", generation: 3 }),
    });
    await processMirrorSyncMessages([first.msg, second.msg], h.env);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({
      scope: "deps",
      paths: ["/b"],
      structuralTables: ["entries"],
    });
    expect(h.dispatchSpy.mock.calls[0]?.[3]?.absorbedJobs).toEqual([{ id: "a", generation: 1 }]);
    expect(h.finishSpy).not.toHaveBeenCalled();
  });

  test("Inline full dispatch absorbs same-origin live jobs as completed except primary and acks all", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "j-full", generation: 4, status: "scheduled" }),
      makeJob({ id: "j-d1", generation: 1, status: "queued" }),
      makeJob({ id: "j-d2", generation: 3, status: "running" }),
    ]);
    const mFull = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "j-full", generation: 4 }),
    });
    const mD1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/d1"] }, { id: "j-d1", generation: 1 }),
    });
    const mD2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/d2"] }, { id: "j-d2", generation: 3 }),
    });
    await processMirrorSyncMessages([mFull.msg, mD1.msg, mD2.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy).toHaveBeenCalledWith(
      h.env,
      ORIGIN_A,
      { scope: "full", tier: "full" },
      {
        d1Bookmark: undefined,
        trackProgress: false,
        startedAt: undefined,
        taskJobId: "j-full",
        taskGeneration: 4,
        absorbedJobs: [
          { id: "j-d1", generation: 1 },
          { id: "j-d2", generation: 3 },
        ],
      },
    );
    expect(h.finishSpy.mock.calls.map((c) => c.slice(0, 4))).toEqual([
      [h.db, "j-d1", 1, "completed"],
      [h.db, "j-d2", 3, "completed"],
    ]);
    for (const m of [mFull, mD1, mD2]) {
      expect(m.ack).toHaveBeenCalledTimes(1);
      expect(m.retry).not.toHaveBeenCalled();
    }
  });

  test("ORIGIN_A full + ORIGIN_B deps dispatch independently without cross-origin absorption", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "j-full-a", generation: 2, status: "queued" }),
      makeJob({ id: "j-dep-b", generation: 4, status: "queued" }),
    ]);
    const mFullA = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "j-full-a", generation: 2 }),
    });
    const mDepB = makeMessage({
      body: mirrorBody({ origin: ORIGIN_B, paths: ["/b-only"] }, { id: "j-dep-b", generation: 4 }),
    });
    await processMirrorSyncMessages([mFullA.msg, mDepB.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(2);
    expect(h.dispatchSpy.mock.calls[0]).toEqual([
      h.env,
      ORIGIN_A,
      { scope: "full", tier: "full" },
      {
        d1Bookmark: undefined,
        trackProgress: false,
        startedAt: undefined,
        taskJobId: "j-full-a",
        taskGeneration: 2,
      },
    ]);
    expect(h.dispatchSpy.mock.calls[1]).toEqual([
      h.env,
      ORIGIN_B,
      { scope: "deps", paths: ["/b-only"] },
      {
        d1Bookmark: undefined,
        trackProgress: undefined,
        startedAt: undefined,
        taskJobId: "j-dep-b",
        taskGeneration: 4,
      },
    ]);
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(mFullA.ack).toHaveBeenCalledTimes(1);
    expect(mDepB.ack).toHaveBeenCalledTimes(1);
    expect(mFullA.retry).not.toHaveBeenCalled();
    expect(mDepB.retry).not.toHaveBeenCalled();
  });

  test("ORIGIN_A full + ORIGIN_B full run as two independent full dispatches", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "j-full-a", generation: 1, status: "queued" }),
      makeJob({ id: "j-full-b", generation: 3, status: "queued" }),
    ]);
    const mFullA = makeMessage({
      body: mirrorBody(
        { origin: ORIGIN_A, scope: "full", d1Bookmark: "bm-a", trackProgress: true },
        { id: "j-full-a", generation: 1 },
      ),
    });
    const mFullB = makeMessage({
      body: mirrorBody(
        { origin: ORIGIN_B, scope: "full", d1Bookmark: "bm-b", trackProgress: false },
        { id: "j-full-b", generation: 3 },
      ),
    });
    await processMirrorSyncMessages([mFullA.msg, mFullB.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(2);
    expect(h.dispatchSpy.mock.calls[0]).toEqual([
      h.env,
      ORIGIN_A,
      { scope: "full", tier: "full" },
      {
        d1Bookmark: "bm-a",
        trackProgress: true,
        startedAt: undefined,
        taskJobId: "j-full-a",
        taskGeneration: 1,
      },
    ]);
    expect(h.dispatchSpy.mock.calls[1]).toEqual([
      h.env,
      ORIGIN_B,
      { scope: "full", tier: "full" },
      {
        d1Bookmark: "bm-b",
        trackProgress: false,
        startedAt: undefined,
        taskJobId: "j-full-b",
        taskGeneration: 3,
      },
    ]);
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(mFullA.ack).toHaveBeenCalledTimes(1);
    expect(mFullB.ack).toHaveBeenCalledTimes(1);
  });

  test("Deps coalescing merges paths/order/bookmarks, dedupes same jobId, absorbs distinct on success", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "j-a1", generation: 1 }),
      makeJob({ id: "j-a2", generation: 2 }),
    ]);
    const t1 = "2026-02-01T00:00:01.000Z";
    const t2 = "2026-02-01T00:00:02.000Z";
    const a1 = makeMessage({
      body: mirrorBody(
        {
          origin: ORIGIN_A,
          paths: ["/p2", "/p1"],
          trackProgress: false,
          d1Bookmark: "bm-1",
          startedAt: t1,
        },
        { id: "j-a1", generation: 1 },
      ),
    });
    const a2 = makeMessage({
      body: mirrorBody(
        {
          origin: ORIGIN_A,
          paths: ["/p1", "/p3"],
          trackProgress: true,
          d1Bookmark: "bm-2",
          startedAt: t2,
        },
        { id: "j-a1", generation: 1 },
      ),
    });
    const a3 = makeMessage({
      body: mirrorBody(
        { origin: ORIGIN_A, paths: ["/p3", "/p4"], d1Bookmark: "", startedAt: "" },
        { id: "j-a2", generation: 2 },
      ),
    });
    const b1 = makeMessage({ body: mirrorBody({ origin: ORIGIN_B, paths: ["/b-only"] }) });
    await processMirrorSyncMessages([a1.msg, a2.msg, a3.msg, b1.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(2);
    expect(h.dispatchSpy.mock.calls[0]?.[1]).toBe(ORIGIN_A);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({
      scope: "deps",
      paths: ["/p1", "/p2", "/p3", "/p4"],
    });
    expect(h.dispatchSpy.mock.calls[0]?.[3]).toEqual({
      d1Bookmark: "first-primary",
      absorbedJobs: [{ id: "j-a1", generation: 1 }],
      trackProgress: true,
      startedAt: t2,
      taskJobId: "j-a2",
      taskGeneration: 2,
    });
    expect(h.dispatchSpy.mock.calls[1]?.[1]).toBe(ORIGIN_B);
    expect(h.dispatchSpy.mock.calls[1]?.[2]).toEqual({ scope: "deps", paths: ["/b-only"] });

    expect(h.finishSpy.mock.calls.map((c) => c.slice(0, 4))).toEqual([
      [h.db, "j-a1", 1, "completed"],
    ]);
    for (const m of [a1, a2, a3, b1]) {
      expect(m.ack).toHaveBeenCalledTimes(1);
      expect(m.retry).not.toHaveBeenCalled();
    }
  });

  test("Deps coalescing never self-absorbs duplicate primary jobId (A,A and A,B,A)", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "j-a", generation: 1 }), makeJob({ id: "j-b", generation: 2 })]);

    // Case 1: A, A -> A remains primary and must NOT be finished as absorbed
    const m1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/1"] }, { id: "j-a", generation: 1 }),
    });
    const m2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/2"] }, { id: "j-a", generation: 1 }),
    });
    await processMirrorSyncMessages([m1.msg, m2.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[3]).toMatchObject({
      taskJobId: "j-a",
      taskGeneration: 1,
    });
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(m1.ack).toHaveBeenCalledTimes(1);
    expect(m2.ack).toHaveBeenCalledTimes(1);
  });

  test("Deps sequence A, B, A preserves active primary A and only completes absorbed B", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "j-a", generation: 1 }), makeJob({ id: "j-b", generation: 2 })]);
    const n1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/1"] }, { id: "j-a", generation: 1 }),
    });
    const n2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/2"] }, { id: "j-b", generation: 2 }),
    });
    const n3 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/3"] }, { id: "j-a", generation: 1 }),
    });
    await processMirrorSyncMessages([n1.msg, n2.msg, n3.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[3]).toMatchObject({
      taskJobId: "j-a",
      taskGeneration: 1,
    });
    // Active primary j-a must NOT be marked completed before chunked rendering finishes.
    expect(h.finishSpy.mock.calls.map((c) => c[1])).toEqual(["j-b"]);
    for (const m of [n1, n2, n3]) expect(m.ack).toHaveBeenCalledTimes(1);
  });

  test("Deps failure on non-final attempt (< 3) retries group messages without marking jobs failed", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "j1", generation: 1 }), makeJob({ id: "j2", generation: 2 })]);
    h.dispatchSpy.mockRejectedValueOnce(new Error("deps transient failure"));
    const m1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "j1", generation: 1 }),
      attempts: 1,
    });
    const m2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/b"] }, { id: "j2", generation: 2 }),
      attempts: 2,
    });
    await processMirrorSyncMessages([m1.msg, m2.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy).not.toHaveBeenCalled();
    for (const m of [m1, m2]) {
      expect(m.retry).toHaveBeenCalledTimes(1);
      expect(m.ack).not.toHaveBeenCalled();
    }
  });

  test("Deps failure on final attempt (>= 3) marks active + absorbed failed with message and retries", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "j1", generation: 1 }), makeJob({ id: "j2", generation: 2 })]);
    h.dispatchSpy.mockRejectedValueOnce(new Error("R2 write timeout"));
    const m1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "j1", generation: 1 }),
      attempts: 3,
    });
    const m2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/b"] }, { id: "j2", generation: 2 }),
      attempts: 3,
    });
    await processMirrorSyncMessages([m1.msg, m2.msg], h.env);

    expect(h.finishSpy).toHaveBeenCalledTimes(2);
    expect(h.finishSpy).toHaveBeenCalledWith(h.db, "j2", 2, "failed", {
      error: "R2 write timeout",
    });
    expect(h.finishSpy).toHaveBeenCalledWith(h.db, "j1", 1, "failed", {
      error: "R2 write timeout",
    });
    for (const m of [m1, m2]) {
      expect(m.retry).toHaveBeenCalledTimes(1);
      expect(m.ack).not.toHaveBeenCalled();
    }
  });

  test("Full failure on non-final attempt (< 3) retries same-origin group without marking failed", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "jf", generation: 1 }),
      makeJob({ id: "jd1", generation: 2 }),
      makeJob({ id: "jd2", generation: 3 }),
    ]);
    h.dispatchSpy.mockRejectedValueOnce(new Error("full transient failure"));
    const mFull = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "jf", generation: 1 }),
      attempts: 2,
    });
    const mD1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/d1"] }, { id: "jd1", generation: 2 }),
    });
    const mD2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/d2"] }, { id: "jd2", generation: 3 }),
    });
    await processMirrorSyncMessages([mFull.msg, mD1.msg, mD2.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy).not.toHaveBeenCalled();
    for (const m of [mFull, mD1, mD2]) {
      expect(m.retry).toHaveBeenCalledTimes(1);
      expect(m.ack).not.toHaveBeenCalled();
    }
  });

  test("Full failure with mixed attempts marks only exhausted jobs failed and retries group", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "jf", generation: 3 }),
      makeJob({ id: "jd1", generation: 1 }),
      makeJob({ id: "jd2", generation: 2 }),
    ]);
    h.dispatchSpy.mockRejectedValueOnce(new Error("full failed hard"));
    const mFull = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "jf", generation: 3 }),
      attempts: 1,
    });
    const mD1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/d1"] }, { id: "jd1", generation: 1 }),
      attempts: 3,
    });
    const mD2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/d2"] }, { id: "jd2", generation: 2 }),
    });
    await processMirrorSyncMessages([mFull.msg, mD1.msg, mD2.msg], h.env);

    expect(h.finishSpy.mock.calls.map((c) => c.slice(0, 5))).toEqual([
      [h.db, "jd1", 1, "failed", { error: "full failed hard" }],
    ]);
    for (const m of [mFull, mD1, mD2]) {
      expect(m.retry).toHaveBeenCalledTimes(1);
      expect(m.ack).not.toHaveBeenCalled();
    }
  });

  test("Mixed attempts in same origin only mark final-attempt job failed", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "j-final", generation: 2 }),
      makeJob({ id: "j-fresh", generation: 1 }),
    ]);
    h.dispatchSpy.mockRejectedValueOnce(new Error("origin overload"));
    const mFinal = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/final"] }, { id: "j-final", generation: 2 }),
      attempts: 3,
    });
    const mFresh = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/fresh"] }, { id: "j-fresh", generation: 1 }),
      attempts: 1,
    });
    await processMirrorSyncMessages([mFinal.msg, mFresh.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy.mock.calls.map((c) => c.slice(0, 5))).toEqual([
      [h.db, "j-final", 2, "failed", { error: "origin overload" }],
    ]);
    expect(mFinal.retry).toHaveBeenCalledTimes(1);
    expect(mFresh.retry).toHaveBeenCalledTimes(1);
    expect(mFinal.ack).not.toHaveBeenCalled();
    expect(mFresh.ack).not.toHaveBeenCalled();
  });

  test("Same job appearing on both attempts=3 and attempts=1 messages is NOT marked failed", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "j-shared", generation: 5 })]);
    h.dispatchSpy.mockRejectedValueOnce(new Error("transient outage"));
    const mFinal = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/1"] }, { id: "j-shared", generation: 5 }),
      attempts: 3,
    });
    const mFresh = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/2"] }, { id: "j-shared", generation: 5 }),
      attempts: 1,
    });
    await processMirrorSyncMessages([mFinal.msg, mFresh.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(mFinal.retry).toHaveBeenCalledTimes(1);
    expect(mFresh.retry).toHaveBeenCalledTimes(1);
    expect(mFinal.ack).not.toHaveBeenCalled();
    expect(mFresh.ack).not.toHaveBeenCalled();
  });

  test("D1 quota error during full or deps dispatch acks affected messages and releases tracked jobs", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "jf", generation: 1 }),
      makeJob({ id: "j-da", generation: 1 }),
      makeJob({ id: "j-db", generation: 1 }),
    ]);

    h.dispatchSpy.mockRejectedValueOnce(QUOTA_ERR);
    const mFull = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "jf", generation: 1 }),
      attempts: 3,
    });
    const mDepA = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "j-da", generation: 1 }),
      attempts: 3,
    });
    await processMirrorSyncMessages([mFull.msg, mDepA.msg], h.env);
    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    for (const m of [mFull, mDepA]) {
      expect(m.ack).toHaveBeenCalledTimes(1);
      expect(m.retry).not.toHaveBeenCalled();
    }
    expect(h.finishSpy).toHaveBeenCalledTimes(2);

    h.dispatchSpy.mockClear();
    h.dispatchSpy.mockRejectedValueOnce(QUOTA_ERR);
    const depsA = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a2"] }, { id: "j-da", generation: 1 }),
      attempts: 3,
    });
    const depsB = makeMessage({
      body: mirrorBody({ origin: ORIGIN_B, paths: ["/b2"] }, { id: "j-db", generation: 1 }),
      attempts: 3,
    });
    await processMirrorSyncMessages([depsA.msg, depsB.msg], h.env);
    expect(h.dispatchSpy).toHaveBeenCalledTimes(2);
    for (const m of [depsA, depsB]) {
      expect(m.ack).toHaveBeenCalledTimes(1);
      expect(m.retry).not.toHaveBeenCalled();
    }
    expect(h.finishSpy).toHaveBeenCalledTimes(3);
  });

  test("Error in finishTrackedJobs during final-attempt failure handling is logged and retries msgs", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "jf", generation: 1 })]);
    h.dispatchSpy.mockRejectedValueOnce(new Error("full exploded"));
    const dbErr = new Error("mark failed exploded");
    h.finishSpy.mockRejectedValueOnce(dbErr);
    const mFull = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "jf", generation: 1 }),
      attempts: 3,
    });
    await processMirrorSyncMessages([mFull.msg], h.env);

    expect(mFull.retry).toHaveBeenCalledTimes(1);
    expect(mFull.ack).not.toHaveBeenCalled();
    expect(h.finishSpy).toHaveBeenCalledTimes(1);
    expect(h.consoleErrSpy.mock.calls.some((c) => c.includes(dbErr))).toBe(true);

    h.consoleErrSpy.mockClear();
    h.liveJobsById([makeJob({ id: "j-dp", generation: 2 })]);
    h.dispatchSpy.mockRejectedValueOnce(new Error("deps exploded"));
    const depsDbErr = new Error("deps mark failed exploded");
    h.finishSpy.mockRejectedValueOnce(depsDbErr);
    const mDeps = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "j-dp", generation: 2 }),
      attempts: 4,
    });
    await processMirrorSyncMessages([mDeps.msg], h.env);
    expect(mDeps.retry).toHaveBeenCalledTimes(1);
    expect(mDeps.ack).not.toHaveBeenCalled();
    expect(h.consoleErrSpy.mock.calls.some((c) => c.includes(depsDbErr))).toBe(true);
  });

  test("Duplicate job IDs across messages are only finished once (deduplicated)", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "j-full", generation: 1 }),
      makeJob({ id: "j-dup", generation: 2 }),
    ]);
    const mFull = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "j-full", generation: 1 }),
    });
    const mD1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "j-dup", generation: 2 }),
    });
    const mD2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/b"] }, { id: "j-dup", generation: 2 }),
    });
    await processMirrorSyncMessages([mFull.msg, mD1.msg, mD2.msg], h.env);

    expect(h.finishSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy.mock.calls[0]?.slice(0, 4)).toEqual([h.db, "j-dup", 2, "completed"]);
    for (const m of [mFull, mD1, mD2]) expect(m.ack).toHaveBeenCalledTimes(1);

    h.finishSpy.mockClear();
    h.dispatchSpy.mockRejectedValueOnce(new Error("full fail dedup"));
    const f1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "j-dup", generation: 2 }),
      attempts: 3,
    });
    const f2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/c"] }, { id: "j-dup", generation: 2 }),
      attempts: 3,
    });
    await processMirrorSyncMessages([f1.msg, f2.msg], h.env);
    expect(h.finishSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy).toHaveBeenCalledWith(h.db, "j-dup", 2, "failed", {
      error: "full fail dedup",
    });
    expect(f1.retry).toHaveBeenCalledTimes(1);
    expect(f2.retry).toHaveBeenCalledTimes(1);
  });

  test("One origin's deps failure or D1 quota error does not block another origin's group", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "ja", generation: 1 }), makeJob({ id: "jb", generation: 1 })]);

    h.dispatchSpy.mockImplementation(async (_env, origin) => {
      if (origin === ORIGIN_A) throw new Error("origin A down");
      return {
        queued: true,
        written: 0,
        total: 0,
        deleted: 0,
        purged: 0,
        durationMs: 0,
      } as unknown as DispatchResult;
    });
    const a1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "ja", generation: 1 }),
      attempts: 1,
    });
    const b1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_B, paths: ["/b"] }, { id: "jb", generation: 1 }),
      attempts: 1,
    });
    await processMirrorSyncMessages([a1.msg, b1.msg], h.env);
    expect(h.dispatchSpy).toHaveBeenCalledTimes(2);
    expect(a1.retry).toHaveBeenCalledTimes(1);
    expect(a1.ack).not.toHaveBeenCalled();
    expect(b1.ack).toHaveBeenCalledTimes(1);
    expect(b1.retry).not.toHaveBeenCalled();

    h.dispatchSpy.mockClear();
    h.dispatchSpy.mockImplementation(async (_env, origin) => {
      if (origin === ORIGIN_A) throw QUOTA_ERR;
      return {
        queued: true,
        written: 0,
        total: 0,
        deleted: 0,
        purged: 0,
        durationMs: 0,
      } as unknown as DispatchResult;
    });
    const qa = makeMessage({ body: mirrorBody({ origin: ORIGIN_A, paths: ["/a2"] }) });
    const qb = makeMessage({ body: mirrorBody({ origin: ORIGIN_B, paths: ["/b2"] }) });
    await processMirrorSyncMessages([qa.msg, qb.msg], h.env);
    expect(h.dispatchSpy).toHaveBeenCalledTimes(2);
    expect(qa.ack).toHaveBeenCalledTimes(1);
    expect(qa.retry).not.toHaveBeenCalled();
    expect(qb.ack).toHaveBeenCalledTimes(1);
    expect(qb.retry).not.toHaveBeenCalled();
  });

  test("No-DB mode skips finishTrackedJobs cleanly without throwing", async () => {
    const h = setup({ withDb: false });
    const mFull = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "j-full", generation: 1 }),
    });
    const mD1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_B, paths: ["/a"] }, { id: "j-dep1", generation: 2 }),
    });
    const mD2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_B, paths: ["/b"] }, { id: "j-dep2", generation: 3 }),
    });
    await expect(
      processMirrorSyncMessages([mFull.msg, mD1.msg, mD2.msg], h.env),
    ).resolves.toBeUndefined();

    expect(h.getJobSpy).not.toHaveBeenCalled();
    expect(h.markRunningSpy).not.toHaveBeenCalled();
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(h.dispatchSpy).toHaveBeenCalledTimes(2);
    expect(h.dispatchSpy.mock.calls[0]?.[1]).toBe(ORIGIN_A);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({ scope: "full", tier: "full" });
    expect(h.dispatchSpy.mock.calls[0]?.[3]).toMatchObject({ taskJobId: "j-full" });
    expect(h.dispatchSpy.mock.calls[1]?.[1]).toBe(ORIGIN_B);
    expect(h.dispatchSpy.mock.calls[1]?.[2]).toEqual({ scope: "deps", paths: ["/a", "/b"] });
    expect(h.dispatchSpy.mock.calls[1]?.[3]).toMatchObject({ taskJobId: "j-dep2" });
    for (const m of [mFull, mD1, mD2]) {
      expect(m.ack).toHaveBeenCalledTimes(1);
      expect(m.retry).not.toHaveBeenCalled();
    }
  });
});

describe("mirror-queue characterization [provisional]", () => {
  test("[provisional] same-origin full dispatch uses primary for conflicting bookmarks and ORs trackProgress", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "j-full-1", generation: 1 }),
      makeJob({ id: "j-full-2", generation: 5 }),
    ]);
    const m1 = makeMessage({
      body: mirrorBody(
        {
          origin: ORIGIN_A,
          scope: "full",
          d1Bookmark: "bm-first",
          startedAt: "2026-03-01T00:00:01.000Z",
          trackProgress: true,
        },
        { id: "j-full-1", generation: 1 },
      ),
    });
    const m2 = makeMessage({
      body: mirrorBody(
        {
          origin: `  ${ORIGIN_A}  `,
          scope: "full",
          d1Bookmark: "bm-last",
          startedAt: "2026-03-01T00:00:02.000Z",
          trackProgress: false,
        },
        { id: "j-full-2", generation: 5 },
      ),
    });
    await processMirrorSyncMessages([m1.msg, m2.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy).toHaveBeenCalledWith(
      h.env,
      ORIGIN_A,
      { scope: "full", tier: "full" },
      {
        d1Bookmark: "first-primary",
        absorbedJobs: [{ id: "j-full-1", generation: 1 }],
        trackProgress: true,
        startedAt: "2026-03-01T00:00:02.000Z",
        taskJobId: "j-full-2",
        taskGeneration: 5,
      },
    );
    expect(h.finishSpy.mock.calls.map((c) => c.slice(0, 4))).toEqual([
      [h.db, "j-full-1", 1, "completed"],
    ]);
    expect(m1.ack).toHaveBeenCalledTimes(1);
    expect(m2.ack).toHaveBeenCalledTimes(1);
  });

  test("[provisional] an untracked full borrows the live generation of a grouped job", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({ id: "j-d1", generation: 1 }),
      makeJob({ id: "j-d2", generation: 2 }),
    ]);
    const mFull = makeMessage({ body: mirrorBody({ origin: ORIGIN_A, scope: "full" }) });
    const mD1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "j-d1", generation: 1 }),
    });
    const mD2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/b"] }, { id: "j-d2", generation: 2 }),
    });
    await processMirrorSyncMessages([mFull.msg, mD1.msg, mD2.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[3]).toMatchObject({
      taskJobId: "j-d2",
      taskGeneration: 2,
      absorbedJobs: [{ id: "j-d1", generation: 1 }],
    });
    expect(h.finishSpy.mock.calls.map((c) => c.slice(0, 4))).toEqual([
      [h.db, "j-d1", 1, "completed"],
    ]);
    for (const m of [mFull, mD1, mD2]) expect(m.ack).toHaveBeenCalledTimes(1);
  });

  test("[provisional] full dispatch fallback origin uses env.SITE_ORIGIN when not overridden", async () => {
    const fallback = "https://fallback.example.com";
    const h = setup({ siteOrigin: `  ${fallback}  ` });
    const m = makeMessage({ body: mirrorBody({ origin: "   ", scope: "full" }) });
    await processMirrorSyncMessages([m.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[1]).toBe(fallback);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({ scope: "full", tier: "full" });
    expect(m.ack).toHaveBeenCalledTimes(1);
  });

  test("[provisional] structural hints reach the route planner alongside dependency hits", async () => {
    const h = setup();
    const m = makeMessage({
      body: mirrorBody({
        origin: ORIGIN_A,
        scope: "deps",
        paths: ["/a"],
        structuralTables: ["entries"],
      }),
    });
    await processMirrorSyncMessages([m.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({
      scope: "deps",
      paths: ["/a"],
      structuralTables: ["entries"],
    });
    expect(m.ack).toHaveBeenCalledTimes(1);
    expect(m.retry).not.toHaveBeenCalled();
  });

  test("[provisional] missing attempts property defaults to 1 (not final attempt)", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "j1", generation: 1 })]);
    h.dispatchSpy.mockRejectedValueOnce(new Error("deps failure on first try"));
    const m = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "j1", generation: 1 }),
    });
    expect("attempts" in (m.msg as unknown as Record<string, unknown>)).toBe(false);
    await processMirrorSyncMessages([m.msg], h.env);

    expect(m.retry).toHaveBeenCalledTimes(1);
    expect(m.ack).not.toHaveBeenCalled();
    expect(h.finishSpy).not.toHaveBeenCalled();
  });

  test("[provisional] non-Error thrown value is formatted via String(err) on final attempt", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "j-str", generation: 2 })]);
    h.dispatchSpy.mockRejectedValueOnce("string dispatch failure" as never);
    const m = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "j-str", generation: 2 }),
      attempts: 3,
    });
    await processMirrorSyncMessages([m.msg], h.env);

    expect(h.finishSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy).toHaveBeenCalledWith(h.db, "j-str", 2, "failed", {
      error: "string dispatch failure",
    });
    expect(m.retry).toHaveBeenCalledTimes(1);
    expect(m.ack).not.toHaveBeenCalled();
  });

  test("[provisional] deps message with empty second job keeps earlier live taskJobId", async () => {
    const h = setup();
    h.getJobSpy.mockImplementation(async (_db, id) =>
      id === "job-first" ? makeJob({ id: "job-first", generation: 4 }) : null,
    );
    const m1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "job-first", generation: 4 }),
    });
    const m2NoJob = makeMessage({ body: mirrorBody({ origin: ORIGIN_A, paths: ["/b"] }) });
    const m3Missing = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/c"] }, { id: "job-missing", generation: 1 }),
    });
    await processMirrorSyncMessages([m1.msg, m2NoJob.msg, m3Missing.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({
      scope: "deps",
      paths: ["/a", "/b", "/c"],
    });
    expect(h.dispatchSpy.mock.calls[0]?.[3]).toMatchObject({
      taskJobId: "job-first",
      taskGeneration: 4,
    });
    expect(h.finishSpy).not.toHaveBeenCalled();
    for (const m of [m1, m2NoJob, m3Missing]) expect(m.ack).toHaveBeenCalledTimes(1);
  });

  test("[provisional] deps message whose meta.paths provides paths when data.paths empty dispatches deps", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({
        id: "j-meta",
        generation: 2,
        meta: { paths: ["/from-meta", "", 7, null] },
      }),
    ]);
    const m = makeMessage({
      body: mirrorBody(
        { origin: ORIGIN_A, scope: "deps", paths: [] },
        { id: "j-meta", generation: 2 },
      ),
    });
    await processMirrorSyncMessages([m.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({
      scope: "deps",
      paths: ["/from-meta"],
    });
    expect(h.dispatchSpy.mock.calls[0]?.[3]).toMatchObject({
      taskJobId: "j-meta",
      taskGeneration: 2,
    });
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(m.ack).toHaveBeenCalledTimes(1);
  });

  test("[provisional] error from finishTrackedJobs(completed) after successful full/deps dispatch retries msgs", async () => {
    const h = setup();
    h.liveJobsById([makeJob({ id: "jf", generation: 1 }), makeJob({ id: "jd", generation: 2 })]);
    h.finishSpy.mockRejectedValueOnce(new Error("complete mark failed"));
    const mFull = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, scope: "full" }, { id: "jf", generation: 1 }),
    });
    const mDep = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "jd", generation: 2 }),
    });
    await processMirrorSyncMessages([mFull.msg, mDep.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy.mock.calls[0]?.[3]).toBe("completed");
    for (const m of [mFull, mDep]) {
      expect(m.retry).toHaveBeenCalledTimes(1);
      expect(m.ack).not.toHaveBeenCalled();
    }

    h.dispatchSpy.mockClear();
    h.finishSpy.mockClear();
    h.liveJobsById([
      makeJob({ id: "j-ds1", generation: 1 }),
      makeJob({ id: "j-ds2", generation: 2 }),
    ]);
    h.finishSpy.mockRejectedValueOnce(new Error("deps complete mark failed"));
    const d1 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/d1"] }, { id: "j-ds1", generation: 1 }),
    });
    const d2 = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/d2"] }, { id: "j-ds2", generation: 2 }),
    });
    await processMirrorSyncMessages([d1.msg, d2.msg], h.env);

    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy.mock.calls[0]?.[3]).toBe("completed");
    for (const m of [d1, d2]) {
      expect(m.retry).toHaveBeenCalledTimes(1);
      expect(m.ack).not.toHaveBeenCalled();
    }
  });

  test("[provisional] non-quota envelope resolve error only retries that message; others dispatch", async () => {
    const h = setup();
    h.getJobSpy.mockImplementation(async (_db, id) => {
      if (id === "job-bad") throw new Error("D1 transient read error");
      return null;
    });
    const mBad = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/bad"] }, { id: "job-bad", generation: 1 }),
    });
    const mA = makeMessage({ body: mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }) });
    const mB = makeMessage({ body: mirrorBody({ origin: ORIGIN_B, paths: ["/b"] }) });
    await processMirrorSyncMessages([mBad.msg, mA.msg, mB.msg], h.env);

    expect(mBad.retry).toHaveBeenCalledTimes(1);
    expect(mBad.ack).not.toHaveBeenCalled();
    expect(mA.ack).toHaveBeenCalledTimes(1);
    expect(mA.retry).not.toHaveBeenCalled();
    expect(mB.ack).toHaveBeenCalledTimes(1);
    expect(mB.retry).not.toHaveBeenCalled();

    expect(h.dispatchSpy).toHaveBeenCalledTimes(2);
    expect(h.dispatchSpy.mock.calls.map((c) => c[1])).toEqual([ORIGIN_A, ORIGIN_B]);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({ scope: "deps", paths: ["/a"] });
    expect(h.dispatchSpy.mock.calls[1]?.[2]).toEqual({ scope: "deps", paths: ["/b"] });
  });

  test("[provisional] deps group with equal existing.generation === envJob.generation is NOT skipped", async () => {
    const h = setup();
    h.liveJobsById([
      makeJob({
        id: "j-eq",
        generation: 3,
        status: "scheduled",
        meta: { paths: ["/from-meta"] },
      }),
    ]);
    const m = makeMessage({
      body: mirrorBody(
        { origin: ORIGIN_A, scope: "deps", paths: ["/p"] },
        { id: "j-eq", generation: 3 },
      ),
    });
    await processMirrorSyncMessages([m.msg], h.env);

    expect(h.markRunningSpy).not.toHaveBeenCalled();
    expect(h.dispatchSpy).toHaveBeenCalledTimes(1);
    expect(h.dispatchSpy.mock.calls[0]?.[2]).toEqual({
      scope: "deps",
      paths: ["/from-meta", "/p"],
    });
    expect(h.dispatchSpy.mock.calls[0]?.[3]).toMatchObject({
      taskJobId: "j-eq",
      taskGeneration: 3,
    });
    expect(m.ack).toHaveBeenCalledTimes(1);
    expect(m.retry).not.toHaveBeenCalled();
  });

  test("result.busy defers via TASK_QUEUE while result.skipped acks cleanly without deferring", async () => {
    const h = setup();
    const sent: Array<{ body: unknown; options?: unknown }> = [];
    const env = {
      DB: h.db,
      SITE_ORIGIN: ORIGIN_A,
      TASK_QUEUE: {
        send: async (body: unknown, options?: unknown) => {
          sent.push({ body, options });
        },
        sendBatch: async () => {},
      },
    } as unknown as RinEnv;
    h.liveJobsById([
      makeJob({ id: "j-primary", generation: 2, status: "queued" }),
      makeJob({ id: "j-absorbed", generation: 1, status: "queued" }),
    ]);

    // Case 1: busy re-enqueues with backoff and does not finish absorbed jobs.
    h.dispatchSpy.mockResolvedValueOnce({
      queued: true,
      busy: true,
      total: 0,
      written: 0,
    });
    const mBusy = makeMessage({
      body: {
        ...mirrorBody({ origin: ORIGIN_A, paths: ["/a"] }, { id: "j-primary", generation: 2 }),
        deferrals: 1,
      },
    });
    await processMirrorSyncMessages([mBusy.msg], env);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ deferrals: 2 });
    expect(sent[0]?.options).toEqual({ delaySeconds: 10 });
    expect(h.finishSpy).not.toHaveBeenCalled();
    expect(mBusy.ack).toHaveBeenCalledTimes(1);

    // Case 2: skipped acks cleanly as a superseded no-op without re-enqueueing.
    sent.length = 0;
    h.dispatchSpy.mockResolvedValueOnce({
      queued: false,
      skipped: true,
      total: 0,
      written: 0,
    });
    const mAbsorbed = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/b"] }, { id: "j-absorbed", generation: 1 }),
    });
    const mPrimary = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/c"] }, { id: "j-primary", generation: 2 }),
    });
    await processMirrorSyncMessages([mAbsorbed.msg, mPrimary.msg], env);
    expect(sent).toHaveLength(0);
    expect(h.finishSpy).toHaveBeenCalledTimes(1);
    expect(h.finishSpy).toHaveBeenCalledWith(h.db, "j-absorbed", 1, "completed", undefined);
    expect(mAbsorbed.ack).toHaveBeenCalledTimes(1);
    expect(mPrimary.ack).toHaveBeenCalledTimes(1);
    expect(mAbsorbed.retry).not.toHaveBeenCalled();
    expect(mPrimary.retry).not.toHaveBeenCalled();
  });

  test("D1 read-only error acks mirror:sync message cleanly instead of retrying", async () => {
    const h = setup();
    h.dispatchSpy.mockRejectedValueOnce(
      new Error("D1_ERROR: attempt to write a readonly database"),
    );
    const m = makeMessage({
      body: mirrorBody({ origin: ORIGIN_A, paths: ["/ro"] }, { id: "j-ro", generation: 1 }),
    });
    await processMirrorSyncMessages([m.msg], h.env);
    expect(m.ack).toHaveBeenCalledTimes(1);
    expect(m.retry).not.toHaveBeenCalled();
  });
});
