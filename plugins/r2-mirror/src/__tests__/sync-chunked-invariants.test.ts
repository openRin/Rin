import { describe, expect, spyOn, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import * as inputProvMod from "@openrin/server/input-provenance";
import { publicPathToR2Key } from "../mirror/paths.ts";
import type { PreparedMirrorPlan } from "../mirror/plan.ts";
import * as planMod from "../mirror/plan.ts";
import * as renderMod from "../mirror/render.ts";
import {
  claimFinalizeLock,
  dispatchMirrorSyncChunked,
  processMirrorRenderBatch,
} from "../mirror/sync-chunked.ts";
import * as finalizeMod from "../mirror/sync-chunked-finalize.ts";
import * as taskJobMod from "../mirror/task-job-sync.ts";
import {
  MANIFEST_KEY,
  type MirrorChunkReceipt,
  type MirrorJobPlan,
  mirrorJobChunkKey,
  mirrorJobFinalizeLockKey,
  mirrorJobPlanKey,
} from "../mirror/types.ts";

function createInMemoryBucket() {
  const store = new Map<string, string>();
  const putCalls: Array<{ key: string; opts?: Record<string, unknown> }> = [];
  const deleteCalls: string[] = [];
  const headCalls: string[] = [];

  const bucket = {
    async head(key: string) {
      headCalls.push(key);
      return store.has(key) ? { key, etag: "e1" } : null;
    },
    async get(key: string) {
      const val = store.get(key);
      return val === undefined ? null : { key, etag: "e1", text: async () => val };
    },
    async put(key: string, val: string | Uint8Array, opts?: Record<string, unknown>) {
      putCalls.push({ key, opts });
      const onlyIf = opts?.onlyIf as { etagDoesNotMatch?: string } | undefined;
      if (onlyIf?.etagDoesNotMatch === "*" && store.has(key)) return null;
      store.set(key, typeof val === "string" ? val : new TextDecoder().decode(val));
      return { key, etag: "e2" };
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        deleteCalls.push(k);
        store.delete(k);
      }
    },
    async list(opts?: { prefix?: string }) {
      const prefix = opts?.prefix ?? "";
      const objects = [...store.keys()]
        .filter((k) => k.startsWith(prefix))
        .sort()
        .map((key) => ({ key }));
      return { objects, truncated: false, cursor: undefined };
    },
  };

  return { bucket: bucket as unknown as R2Bucket, store, putCalls, deleteCalls, headCalls };
}

function createFakeQueue(opts?: {
  failSendBatchTimes?: number;
  failSendAlways?: boolean;
  failSendOnce?: boolean;
  omitSendBatch?: boolean;
}) {
  const sentBatches: Array<Array<{ body: unknown }>> = [];
  const sentSingles: unknown[] = [];
  let sendBatchAttempts = 0;
  let sendSingleAttempts = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  let failedOnce = false;

  const binding: Record<string, unknown> = {
    async send(body: unknown) {
      sendSingleAttempts += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      try {
        if (opts?.failSendAlways) throw new Error("queue send down");
        if (opts?.failSendOnce && !failedOnce) {
          failedOnce = true;
          throw new Error("transient send failure");
        }
        sentSingles.push(body);
      } finally {
        inFlight -= 1;
      }
    },
  };

  if (!opts?.omitSendBatch) {
    binding.sendBatch = async (messages: Array<{ body: unknown }>) => {
      sendBatchAttempts += 1;
      if (sendBatchAttempts <= (opts?.failSendBatchTimes ?? 0)) {
        throw new Error("sendBatch failure");
      }
      sentBatches.push(messages);
    };
  }

  return {
    binding: binding as unknown as Queue<unknown>,
    sentBatches,
    sentSingles,
    stats: () => ({ sendBatchAttempts, sendSingleAttempts, maxInFlight }),
  };
}

function makeMinimalDb(): D1Database {
  const settings = [
    { key: "site.initialized", value_json: "true", is_public: 1 },
    {
      key: "i18n.config",
      value_json: JSON.stringify({ defaultLocale: "en", enabledLocales: ["en"] }),
      is_public: 1,
    },
  ];
  const stmt = (sql: string) => ({
    bind() {
      return this;
    },
    async first() {
      return null;
    },
    async all() {
      return { results: sql.includes("site_settings") ? settings : [] };
    },
    async run() {
      return { success: true, results: [] };
    },
  });
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: Array<{ all: () => Promise<{ results: unknown[] }> }>) =>
      Promise.all(stmts.map((s) => s.all())),
  } as unknown as D1Database;
}

function makeEnv(bucket: R2Bucket | null, queue?: Queue<unknown>, batchSize?: number): RinEnv {
  return {
    DB: makeMinimalDb(),
    ...(bucket ? { SITE_BUCKET: bucket } : {}),
    ...(queue ? { TASK_QUEUE: queue } : {}),
    ...(batchSize !== undefined ? { RIN_MIRROR_BATCH_SIZE: String(batchSize) } : {}),
  } as unknown as RinEnv;
}

function makePreparedPlan(paths: string[]): PreparedMirrorPlan {
  return {
    scope: "deps",
    epoch: 7,
    pathsToWrite: paths,
    keysToDelete: ["/stale"],
    baseKeys: paths.map(publicPathToR2Key),
    entryKeys: {},
    r2Cache: { enabled: false } as unknown as PreparedMirrorPlan["r2Cache"],
  };
}

describe("sync-chunked invariants (black-box)", () => {
  test("claimFinalizeLock short-circuits existing head, honors conditional put, retries 429 once, and rethrows non-429", async () => {
    const existing = createInMemoryBucket();
    existing.store.set("lock", "1");
    expect(await claimFinalizeLock(existing.bucket, "lock")).toBe(false);
    expect(existing.putCalls).toHaveLength(0);

    const fresh = createInMemoryBucket();
    expect(await claimFinalizeLock(fresh.bucket, "lock")).toBe(true);
    expect(fresh.putCalls).toHaveLength(1);
    expect(fresh.store.get("lock")).toBe("1");

    // Concurrent claims yield exactly one winner.
    const contended = createInMemoryBucket();
    const outcomes = await Promise.all([
      claimFinalizeLock(contended.bucket, "race-lock"),
      claimFinalizeLock(contended.bucket, "race-lock"),
    ]);
    expect(outcomes.sort()).toEqual([false, true]);

    // Conditional put returning null yields false.
    const raced = createInMemoryBucket();
    raced.bucket.put = (async () => null) as never;
    expect(await claimFinalizeLock(raced.bucket, "lock")).toBe(false);

    // 429 on first attempt retries once and succeeds.
    let sleeps = 0;
    let attempts = 0;
    const retryOk = createInMemoryBucket();
    const origPut = retryOk.bucket.put.bind(retryOk.bucket);
    retryOk.bucket.put = (async (k: string, v: string, o?: Record<string, unknown>) => {
      attempts += 1;
      if (attempts === 1) throw new Error("R2 rate limit 429 (code 10058)");
      return origPut(k, v, o);
    }) as never;
    expect(
      await claimFinalizeLock(retryOk.bucket, "lock", {
        baseDelayMs: 5,
        maxDelayMs: 10,
        randomFn: () => 0.5,
        sleepFn: async () => {
          sleeps += 1;
        },
      }),
    ).toBe(true);
    expect(attempts).toBe(2);
    expect(sleeps).toBe(1);

    // 429 followed by head appearing during backoff returns false without second put.
    let appearedAttempts = 0;
    const appeared = createInMemoryBucket();
    appeared.bucket.put = (async () => {
      appearedAttempts += 1;
      appeared.store.set("lock", "other");
      throw new Error("429 too many requests");
    }) as never;
    expect(
      await claimFinalizeLock(appeared.bucket, "lock", {
        sleepFn: async () => {},
      }),
    ).toBe(false);
    expect(appearedAttempts).toBe(1);

    // Persistent 429 rethrows on second attempt.
    let always429Attempts = 0;
    const always429 = createInMemoryBucket();
    always429.bucket.put = (async () => {
      always429Attempts += 1;
      throw new Error("429 rate limited");
    }) as never;
    await expect(
      claimFinalizeLock(always429.bucket, "lock", { sleepFn: async () => {} }),
    ).rejects.toThrow("429");
    expect(always429Attempts).toBe(2);

    // Non-429 error throws immediately without sleeping or retrying.
    let non429Sleeps = 0;
    let non429Attempts = 0;
    const non429 = createInMemoryBucket();
    non429.bucket.put = (async () => {
      non429Attempts += 1;
      throw new Error("R2 permission denied");
    }) as never;
    await expect(
      claimFinalizeLock(non429.bucket, "lock", {
        sleepFn: async () => {
          non429Sleeps += 1;
        },
      }),
    ).rejects.toThrow("permission denied");
    expect(non429Attempts).toBe(1);
    expect(non429Sleeps).toBe(0);
  });

  test("dispatchMirrorSyncChunked returns empty result for missing bucket or empty deps", async () => {
    const resNoBucket = await dispatchMirrorSyncChunked(makeEnv(null), "https://example.com", {
      scope: "full",
    });
    expect(resNoBucket).toEqual({
      queued: false,
      written: 0,
      total: 0,
      deleted: 0,
      purged: 0,
      durationMs: 0,
    });

    const mem = createInMemoryBucket();
    const resEmpty = await dispatchMirrorSyncChunked(makeEnv(mem.bucket), "https://example.com", {
      scope: "deps",
      paths: [],
    });
    expect(resEmpty).toEqual({
      queued: false,
      written: 0,
      total: 0,
      deleted: 0,
      purged: 0,
      durationMs: 0,
    });
    expect(mem.putCalls).toHaveLength(0);
  });

  test("dispatchMirrorSyncChunked slices prevHashes per chunk, retries sendBatch, falls back to bounded singles, and cleans up on 502", async () => {
    const paths = Array.from({ length: 12 }, (_, i) => `/p${i}`);
    const hashes = Object.fromEntries(paths.map((p, i) => [publicPathToR2Key(p), `h${i}`]));
    const manifest = { epoch: 1, keys: paths.map(publicPathToR2Key), entryKeys: {}, hashes };

    // 1) sendBatch fails once, succeeds on retry -> no single fallback.
    const mem1 = createInMemoryBucket();
    mem1.store.set(MANIFEST_KEY, JSON.stringify(manifest));
    mem1.store.set(
      inputProvMod.PAGE_INPUT_DEPS_R2_KEY,
      JSON.stringify({ byPath: { "/p0": ["entry:1"] } }),
    );
    const q1 = createFakeQueue({ failSendBatchTimes: 1 });
    const r1 = await dispatchMirrorSyncChunked(
      makeEnv(mem1.bucket, q1.binding, 2),
      "https://example.com",
      { scope: "deps", paths },
      { retryDelayMs: 0 },
    );
    expect(r1).toEqual({ queued: true, written: 0, total: 12 });
    expect(q1.stats().sendBatchAttempts).toBe(2);
    expect(q1.stats().sendSingleAttempts).toBe(0);
    const allMsgs = q1.sentBatches.flat().map(
      (m) =>
        m.body as {
          type: string;
          data: { paths: string[]; prevHashes?: Record<string, string> };
        },
    );
    expect(allMsgs).toHaveLength(6);
    for (const msg of allMsgs) {
      expect(msg.type).toBe("mirror:render-batch");
      expect(msg.data).toHaveProperty("preloadedSite.siteName");
      const allowedKeys = new Set(msg.data.paths.map(publicPathToR2Key));
      expect(Object.keys(msg.data.prevHashes ?? {}).sort()).toEqual([...allowedKeys].sort());
      for (const hk of allowedKeys) {
        expect(msg.data.prevHashes?.[hk]).toBe(hashes[hk]);
      }
    }

    // 2) sendBatch fails twice -> bounded-concurrency single send fallback (maxInFlight <= 4).
    const mem2 = createInMemoryBucket();
    mem2.store.set(MANIFEST_KEY, JSON.stringify(manifest));
    mem2.store.set(
      inputProvMod.PAGE_INPUT_DEPS_R2_KEY,
      JSON.stringify({ byPath: { "/p0": ["entry:1"] } }),
    );
    const q2 = createFakeQueue({ failSendBatchTimes: 99, failSendOnce: true });
    const r2 = await dispatchMirrorSyncChunked(
      makeEnv(mem2.bucket, q2.binding, 2),
      "https://example.com",
      { scope: "deps", paths },
      { retryDelayMs: 0 },
    );
    expect(r2.queued).toBe(true);
    expect(q2.sentSingles).toHaveLength(6);
    expect(q2.stats().maxInFlight).toBeLessThanOrEqual(4);

    // 3) Total queue failure cleans up persisted job plan JSON and throws 502.
    const consoleErr = console.error;
    console.error = () => {};
    try {
      const mem3 = createInMemoryBucket();
      mem3.store.set(MANIFEST_KEY, JSON.stringify(manifest));
      mem3.store.set(
        inputProvMod.PAGE_INPUT_DEPS_R2_KEY,
        JSON.stringify({ byPath: { "/p0": ["entry:1"] } }),
      );
      const q3 = createFakeQueue({ failSendBatchTimes: 99, failSendAlways: true });
      let thrown: unknown;
      try {
        await dispatchMirrorSyncChunked(
          makeEnv(mem3.bucket, q3.binding, 2),
          "https://example.com",
          { scope: "deps", paths },
          { retryDelayMs: 0 },
        );
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toMatchObject({ status: 502 });
      expect((thrown as Error)?.message).toMatch(/Failed to enqueue background sync/);
      const leftoverPlans = [...mem3.store.keys()].filter((k) => k.startsWith("_rin_mirror_job_"));
      expect(leftoverPlans).toHaveLength(0);
    } finally {
      console.error = consoleErr;
    }

    // 4) Large plan without TASK_QUEUE throws loudly.
    const mem4 = createInMemoryBucket();
    mem4.store.set(MANIFEST_KEY, JSON.stringify(manifest));
    mem4.store.set(
      inputProvMod.PAGE_INPUT_DEPS_R2_KEY,
      JSON.stringify({ byPath: { "/p0": ["entry:1"] } }),
    );
    await expect(
      dispatchMirrorSyncChunked(makeEnv(mem4.bucket, undefined, 2), "https://example.com", {
        scope: "deps",
        paths,
      }),
    ).rejects.toThrow("TASK_QUEUE is required");
  });

  test("processMirrorRenderBatch handles missing bucket, receipt writing, and legacy offset progression", async () => {
    // Missing bucket returns cleanly.
    await expect(
      processMirrorRenderBatch(makeEnv(null), {
        jobId: "j0",
        origin: "https://example.com",
        chunkIndex: 0,
        totalChunks: 2,
        paths: ["/a"],
      }),
    ).resolves.toBeUndefined();

    // Mock sibling render.ts boundary (outside sync-chunked.ts).
    const renderSpy = spyOn(renderMod, "renderBatchToR2Detailed").mockImplementation(
      async (_bucket, _env, _origin, paths) => ({
        writtenKeys: paths.map(publicPathToR2Key),
        unchangedKeys: [],
        failedKeys: [],
        hashes: {},
        depEntries: [],
      }),
    );
    try {
      // Parallel chunk (1 of 2): persists receipt and does not finalize yet.
      const mem = createInMemoryBucket();
      await processMirrorRenderBatch(makeEnv(mem.bucket), {
        jobId: "job-par",
        origin: "https://example.com",
        chunkIndex: 0,
        totalChunks: 2,
        paths: ["/a"],
      });
      const receiptRaw = mem.store.get(mirrorJobChunkKey("job-par", 0));
      expect(receiptRaw).toBeDefined();
      const receipt = JSON.parse(receiptRaw!) as MirrorChunkReceipt;
      expect(receipt.chunkIndex).toBe(0);
      expect(receipt.processed).toBe(1);
      expect(receipt.writtenKeys).toEqual(["a/index.html"]);
      expect(mem.store.has(mirrorJobFinalizeLockKey("job-par"))).toBe(false);

      // Legacy sequential offset mode: advances offset -> enqueues next batch -> enqueues finalize.
      const leg = createInMemoryBucket();
      const q = createFakeQueue();
      const plan: MirrorJobPlan = {
        jobId: "job-leg",
        scope: "full",
        startedAt: "2026-01-01T00:00:00.000Z",
        epoch: 1,
        pathsToWrite: ["/a", "/b", "/c"],
        keysToDelete: [],
        writtenKeys: [],
        baseKeys: [],
        entryKeys: {},
      };
      leg.store.set(mirrorJobPlanKey("job-leg"), JSON.stringify(plan));

      await processMirrorRenderBatch(makeEnv(leg.bucket, q.binding, 2), {
        jobId: "job-leg",
        origin: "https://example.com",
        offset: 0,
      });
      expect(q.sentSingles[0]).toMatchObject({
        type: "mirror:render-batch",
        data: { jobId: "job-leg", offset: 2 },
      });

      await processMirrorRenderBatch(makeEnv(leg.bucket, q.binding, 2), {
        jobId: "job-leg",
        origin: "https://example.com",
        offset: 2,
      });
      expect(q.sentSingles[1]).toMatchObject({
        type: "mirror:finalize",
        data: { jobId: "job-leg" },
      });
      const updated = JSON.parse(leg.store.get(mirrorJobPlanKey("job-leg"))!) as MirrorJobPlan;
      expect(updated.writtenKeys.sort()).toEqual(["a/index.html", "b/index.html", "c/index.html"]);
    } finally {
      renderSpy.mockRestore();
    }
  });

  test("dispatchMirrorSyncChunked small plan renders inline, omits failed when 0, and delegates to finalizeSmallMirrorPlan", async () => {
    const paths = ["/s0", "/s1", "/s2"];
    const plan = makePreparedPlan(paths);
    const mem = createInMemoryBucket();
    const q = createFakeQueue();

    const planSpy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue(plan);
    const finalizeSpy = spyOn(finalizeMod, "finalizeSmallMirrorPlan").mockResolvedValue({
      deleted: 4,
      purged: 5,
      durationMs: 33,
    });
    const renderSpy = spyOn(renderMod, "renderBatchToR2Detailed").mockResolvedValueOnce({
      writtenKeys: ["s0/index.html", "s1/index.html"],
      unchangedKeys: ["s2/index.html"],
      failedKeys: [],
      hashes: { "s0/index.html": "h0" },
      depEntries: [{ path: "/s0", tags: ["t0"] }],
    });
    try {
      const r1 = await dispatchMirrorSyncChunked(
        makeEnv(mem.bucket, q.binding, 4),
        "https://example.com",
        { scope: "deps", paths },
      );
      expect(r1).toEqual({
        queued: false,
        written: 2,
        unchanged: 1,
        total: 3,
        deleted: 4,
        purged: 5,
        durationMs: 33,
      });
      expect("failed" in r1).toBe(false);
      expect(finalizeSpy).toHaveBeenCalledTimes(1);
      expect(finalizeSpy.mock.calls[0]?.[3]).toBe(plan);
      expect(finalizeSpy.mock.calls[0]?.[4]).toEqual(["s0/index.html", "s1/index.html"]);
      expect(finalizeSpy.mock.calls[0]?.[5]).toMatchObject({
        trackProgress: false,
        unchangedKeys: ["s2/index.html"],
        failedKeys: [],
        hashes: { "s0/index.html": "h0" },
        depEntries: [{ path: "/s0", tags: ["t0"] }],
      });
      expect(renderSpy.mock.calls[0]?.[3]).toEqual(paths);
      expect(q.sentBatches).toHaveLength(0);
      expect(q.sentSingles).toHaveLength(0);
      expect([...mem.store.keys()].filter((k) => k.startsWith("_rin_mirror_job_"))).toHaveLength(0);

      renderSpy.mockResolvedValueOnce({
        writtenKeys: [],
        unchangedKeys: ["s2/index.html"],
        failedKeys: ["s0/index.html", "s1/index.html"],
        hashes: {},
        depEntries: [],
      });
      const r2 = await dispatchMirrorSyncChunked(
        makeEnv(mem.bucket, q.binding, 4),
        "https://example.com",
        { scope: "deps", paths },
      );
      expect(r2).toEqual({
        queued: false,
        written: 0,
        unchanged: 1,
        failed: 2,
        total: 3,
        deleted: 4,
        purged: 5,
        durationMs: 33,
      });
      expect(finalizeSpy).toHaveBeenCalledTimes(2);
      expect(finalizeSpy.mock.calls[1]?.[5].failedKeys).toEqual(["s0/index.html", "s1/index.html"]);

      // Exact boundary paths.length === batchSize still renders inline without queueing.
      planSpy.mockResolvedValueOnce(makePreparedPlan(["/b0", "/b1", "/b2", "/b3"]));
      renderSpy.mockResolvedValueOnce({
        writtenKeys: ["b0/index.html"],
        unchangedKeys: [],
        failedKeys: [],
        hashes: {},
        depEntries: [],
      });
      const rEq = await dispatchMirrorSyncChunked(
        makeEnv(mem.bucket, q.binding, 4),
        "https://example.com",
        { scope: "deps", paths: ["/b0", "/b1", "/b2", "/b3"] },
      );
      expect(rEq.queued).toBe(false);
      expect(rEq.total).toBe(4);
      expect(rEq.written).toBe(1);
      expect(q.sentBatches).toHaveLength(0);
      expect(q.sentSingles).toHaveLength(0);
    } finally {
      planSpy.mockRestore();
      renderSpy.mockRestore();
      finalizeSpy.mockRestore();
    }
  });

  test("dispatchMirrorSyncChunked caps sendBatch slices at 100 messages and falls back to singles without sendBatch", async () => {
    const manyPaths = Array.from({ length: 202 }, (_, i) => `/many-${i}`);
    const planSpy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue(
      makePreparedPlan(manyPaths),
    );
    try {
      const mem1 = createInMemoryBucket();
      const q1 = createFakeQueue();
      const r1 = await dispatchMirrorSyncChunked(
        makeEnv(mem1.bucket, q1.binding, 2),
        "https://example.com",
        { scope: "deps", paths: manyPaths },
      );
      expect(r1).toEqual({ queued: true, written: 0, total: 202 });
      expect(q1.sentBatches.map((b) => b.length)).toEqual([100, 1]);
      expect(q1.stats().sendSingleAttempts).toBe(0);
      const allBodies = q1.sentBatches
        .flat()
        .map((m) => m.body as { type: string; data: { chunkIndex: number; totalChunks: number } });
      expect(allBodies.map((b) => b.data.chunkIndex)).toEqual(
        Array.from({ length: 101 }, (_, i) => i),
      );
      expect(
        allBodies.every((b) => b.type === "mirror:render-batch" && b.data.totalChunks === 101),
      ).toBe(true);
      const storedPlanKey = [...mem1.store.keys()].find(
        (k) => k.startsWith("_rin_mirror_job_") && k.endsWith(".json"),
      );
      expect(storedPlanKey).toBeDefined();
      expect(JSON.parse(mem1.store.get(storedPlanKey!)!).totalChunks).toBe(101);

      const smallPaths = manyPaths.slice(0, 5);
      planSpy.mockResolvedValue(makePreparedPlan(smallPaths));
      const mem2 = createInMemoryBucket();
      const q2 = createFakeQueue({ omitSendBatch: true });
      const r2 = await dispatchMirrorSyncChunked(
        makeEnv(mem2.bucket, q2.binding, 2),
        "https://example.com",
        { scope: "deps", paths: smallPaths },
      );
      expect(r2).toEqual({ queued: true, written: 0, total: 5 });
      expect(q2.stats().sendBatchAttempts).toBe(0);
      expect(q2.sentSingles).toHaveLength(3);
      expect(
        q2.sentSingles.map((m) => (m as { data: { chunkIndex: number } }).data.chunkIndex),
      ).toEqual([0, 1, 2]);
    } finally {
      planSpy.mockRestore();
    }
  });

  test("processMirrorRenderBatch parallel chunk skips superseded tasks and toggles optional receipt fields", async () => {
    const supersededSpy = spyOn(taskJobMod, "isMirrorTaskSuperseded").mockResolvedValue(true);
    const progressSpy = spyOn(taskJobMod, "setMirrorChunkProgressIdempotent").mockResolvedValue();
    const renderSpy = spyOn(renderMod, "renderBatchToR2Detailed").mockResolvedValue({
      writtenKeys: ["a/index.html"],
      unchangedKeys: ["u/index.html"],
      failedKeys: ["bad/index.html"],
      hashes: { "a/index.html": "hash-a" },
      depEntries: [{ path: "/a", tags: ["tag-a"] }],
    });
    try {
      const mem = createInMemoryBucket();
      const env = makeEnv(mem.bucket, undefined, 4);
      await processMirrorRenderBatch(env, {
        jobId: "job-sup",
        origin: "https://example.com",
        chunkIndex: 0,
        totalChunks: 2,
        paths: ["/a", "/u"],
        taskJobId: "task-9",
        taskGeneration: 2,
      });
      expect(renderSpy).not.toHaveBeenCalled();
      expect(mem.store.has(mirrorJobChunkKey("job-sup", 0))).toBe(false);
      expect(mem.store.has(mirrorJobFinalizeLockKey("job-sup"))).toBe(false);

      supersededSpy.mockResolvedValue(false);
      const depEntries = [{ path: "/a", tags: ["tag-a"] }];
      await processMirrorRenderBatch(env, {
        jobId: "job-rec",
        origin: "https://example.com",
        chunkIndex: 0,
        totalChunks: 4,
        paths: ["/a", "/u"],
        taskJobId: "task-9",
        taskGeneration: 2,
      });
      expect(supersededSpy).toHaveBeenLastCalledWith(env.DB, "task-9", 2);
      const fullReceipt = JSON.parse(
        mem.store.get(mirrorJobChunkKey("job-rec", 0))!,
      ) as MirrorChunkReceipt;
      expect(fullReceipt).toEqual({
        chunkIndex: 0,
        writtenKeys: ["a/index.html"],
        unchangedKeys: ["u/index.html"],
        failedKeys: ["bad/index.html"],
        hashes: { "a/index.html": "hash-a" },
        depEntries,
        processed: 2,
      });
      progressSpy.mockClear();

      renderSpy.mockResolvedValueOnce({
        writtenKeys: [],
        unchangedKeys: [],
        failedKeys: [],
        hashes: {},
        depEntries: [],
      });
      await processMirrorRenderBatch(env, {
        jobId: "job-rec",
        origin: "https://example.com",
        chunkIndex: 1,
        totalChunks: 4,
        paths: ["/x"],
      });
      const minReceipt = JSON.parse(mem.store.get(mirrorJobChunkKey("job-rec", 1))!) as Record<
        string,
        unknown
      >;
      expect(Object.keys(minReceipt).sort()).toEqual(["chunkIndex", "processed", "writtenKeys"]);
      expect(minReceipt).toMatchObject({ chunkIndex: 1, processed: 1, writtenKeys: [] });
      expect(progressSpy).not.toHaveBeenCalled();
    } finally {
      supersededSpy.mockRestore();
      progressSpy.mockRestore();
      renderSpy.mockRestore();
    }
  });

  test("processMirrorRenderBatch parallel chunk reports progress milestones across totalChunks", async () => {
    const supersededSpy = spyOn(taskJobMod, "isMirrorTaskSuperseded").mockResolvedValue(false);
    const progressSpy = spyOn(taskJobMod, "setMirrorChunkProgressIdempotent").mockResolvedValue();
    const finalizeSpy = spyOn(finalizeMod, "processMirrorFinalize").mockResolvedValue();
    const renderSpy = spyOn(renderMod, "renderBatchToR2Detailed").mockResolvedValue({
      writtenKeys: ["a/index.html"],
      unchangedKeys: [],
      failedKeys: [],
      hashes: {},
      depEntries: [],
    });
    const seedReceipts = (
      mem: ReturnType<typeof createInMemoryBucket>,
      jobId: string,
      n: number,
    ) => {
      for (let i = 0; i < n; i++) {
        mem.store.set(mirrorJobChunkKey(jobId, i), JSON.stringify({ chunkIndex: i }));
      }
    };
    try {
      const baseData = {
        origin: "https://example.com",
        totalChunks: 8,
        totalPaths: 40,
        initialOffset: 4,
        paths: ["/a"],
        taskJobId: "task-prog",
        taskGeneration: 5,
      };

      // totalChunks=8 -> progressStep=2; doneChunks=3 is not a milestone.
      const m3 = createInMemoryBucket();
      seedReceipts(m3, "job-p3", 2);
      await processMirrorRenderBatch(makeEnv(m3.bucket, undefined, 4), {
        ...baseData,
        jobId: "job-p3",
        chunkIndex: 3,
      });
      expect(progressSpy).not.toHaveBeenCalled();

      // doneChunks=4 is a milestone: completedPages = min(39, 4 + 4*4) = 20.
      const m4 = createInMemoryBucket();
      seedReceipts(m4, "job-p4", 3);
      const env4 = makeEnv(m4.bucket, undefined, 4);
      await processMirrorRenderBatch(env4, {
        ...baseData,
        jobId: "job-p4",
        chunkIndex: 4,
      });
      expect(progressSpy).toHaveBeenCalledTimes(1);
      expect(progressSpy).toHaveBeenLastCalledWith(env4.DB, "task-prog", 5, 20, 40);
      expect(finalizeSpy).not.toHaveBeenCalled();

      // doneChunks=7 equals totalChunks-1 milestone even though odd.
      const m7 = createInMemoryBucket();
      seedReceipts(m7, "job-p7", 6);
      await processMirrorRenderBatch(makeEnv(m7.bucket, undefined, 4), {
        ...baseData,
        jobId: "job-p7",
        chunkIndex: 6,
      });
      expect(progressSpy).toHaveBeenCalledTimes(2);
      expect(progressSpy.mock.calls[1]?.slice(1)).toEqual(["task-prog", 5, 32, 40]);
      expect(finalizeSpy).not.toHaveBeenCalled();
    } finally {
      supersededSpy.mockRestore();
      progressSpy.mockRestore();
      finalizeSpy.mockRestore();
      renderSpy.mockRestore();
    }
  });

  test("processMirrorRenderBatch final chunk claims lock, skips when held, and deletes lock on finalize error", async () => {
    const supersededSpy = spyOn(taskJobMod, "isMirrorTaskSuperseded").mockResolvedValue(false);
    const progressSpy = spyOn(taskJobMod, "setMirrorChunkProgressIdempotent").mockResolvedValue();
    const renderSpy = spyOn(renderMod, "renderBatchToR2Detailed").mockResolvedValue({
      writtenKeys: ["z/index.html"],
      unchangedKeys: [],
      failedKeys: [],
      hashes: {},
      depEntries: [],
    });
    const finalizeSpy = spyOn(finalizeMod, "processMirrorFinalize").mockResolvedValue();
    const jobId = "job-fin";
    const lockKey = mirrorJobFinalizeLockKey(jobId);
    const seedSeven = () => {
      const mem = createInMemoryBucket();
      for (let i = 0; i < 7; i++) {
        mem.store.set(
          mirrorJobChunkKey(jobId, i),
          JSON.stringify({ chunkIndex: i, writtenKeys: [`p${i}/index.html`], processed: 1 }),
        );
      }
      return mem;
    };
    const payload = {
      jobId,
      origin: "https://example.com",
      chunkIndex: 7,
      totalChunks: 8,
      totalPaths: 50,
      paths: ["/z"],
      trackProgress: true,
      taskJobId: "task-fin",
      taskGeneration: 11,
    };
    try {
      // 1) Final chunk claims lock and runs finalize.
      const m1 = seedSeven();
      await processMirrorRenderBatch(makeEnv(m1.bucket, undefined, 4), payload);
      expect(finalizeSpy).toHaveBeenCalledTimes(1);
      expect(finalizeSpy.mock.calls[0]?.[1]).toEqual({
        jobId,
        origin: "https://example.com",
        trackProgress: true,
        taskJobId: "task-fin",
        taskGeneration: 11,
      });
      expect(m1.store.has(lockKey)).toBe(true);
      expect(m1.store.has(mirrorJobChunkKey(jobId, 7))).toBe(true);
      expect(progressSpy).not.toHaveBeenCalled();

      // 2) Lock already held -> finalize skipped, receipt still persisted.
      const m2 = seedSeven();
      m2.store.set(lockKey, "1");
      await processMirrorRenderBatch(makeEnv(m2.bucket, undefined, 4), payload);
      expect(finalizeSpy).toHaveBeenCalledTimes(1);
      expect(m2.store.get(lockKey)).toBe("1");
      expect(m2.store.has(mirrorJobChunkKey(jobId, 7))).toBe(true);

      // 3) Finalize throws -> lock deleted and error rethrown.
      const m3 = seedSeven();
      finalizeSpy.mockRejectedValueOnce(new Error("finalize exploded"));
      await expect(
        processMirrorRenderBatch(makeEnv(m3.bucket, undefined, 4), payload),
      ).rejects.toThrow("finalize exploded");
      expect(m3.store.has(lockKey)).toBe(false);
      expect(m3.store.has(mirrorJobChunkKey(jobId, 7))).toBe(true);
    } finally {
      supersededSpy.mockRestore();
      progressSpy.mockRestore();
      renderSpy.mockRestore();
      finalizeSpy.mockRestore();
    }
  });

  test("processMirrorRenderBatch legacy offset mode handles missing queue/plan, dep sync, and unchangedKeys", async () => {
    const renderSpy = spyOn(renderMod, "renderBatchToR2Detailed");
    const depsSpy = spyOn(inputProvMod, "syncPageInputDepsInR2").mockResolvedValue(true);
    try {
      const basePlan: MirrorJobPlan = {
        jobId: "job-legacy-x",
        scope: "full",
        startedAt: "2026-01-01T00:00:00.000Z",
        epoch: 3,
        pathsToWrite: ["/p0", "/p1", "/p2", "/p3"],
        keysToDelete: [],
        writtenKeys: ["existing/index.html"],
        baseKeys: [],
        entryKeys: {},
      };
      const data = { jobId: basePlan.jobId, origin: "https://example.com", offset: 0 };

      // Missing queue returns quietly without touching render or plan.
      const mNoQ = createInMemoryBucket();
      mNoQ.store.set(mirrorJobPlanKey(basePlan.jobId), JSON.stringify(basePlan));
      await processMirrorRenderBatch(makeEnv(mNoQ.bucket, undefined, 2), data);
      expect(renderSpy).not.toHaveBeenCalled();
      expect(JSON.parse(mNoQ.store.get(mirrorJobPlanKey(basePlan.jobId))!).writtenKeys).toEqual([
        "existing/index.html",
      ]);

      // Missing plan object returns quietly without rendering or queueing.
      const mNoPlan = createInMemoryBucket();
      const qNoPlan = createFakeQueue();
      await processMirrorRenderBatch(makeEnv(mNoPlan.bucket, qNoPlan.binding, 2), data);
      expect(renderSpy).not.toHaveBeenCalled();
      expect(qNoPlan.sentSingles).toHaveLength(0);

      // Non-empty depEntries triggers syncPageInputDepsInR2; unchangedKeys appended to writtenKeys.
      const depEntries = [{ path: "/p0", tags: ["t0", "t1"] }];
      renderSpy.mockResolvedValueOnce({
        writtenKeys: ["p0/index.html"],
        unchangedKeys: ["p1/index.html", "u/extra.html"],
        failedKeys: [],
        hashes: {},
        depEntries,
      });
      const mem = createInMemoryBucket();
      mem.store.set(mirrorJobPlanKey(basePlan.jobId), JSON.stringify(basePlan));
      const q = createFakeQueue();
      const env = makeEnv(mem.bucket, q.binding, 2);
      await processMirrorRenderBatch(env, data);
      expect(depsSpy).toHaveBeenCalledTimes(1);
      expect(depsSpy.mock.calls[0]?.[0]).toBe(mem.bucket);
      expect(depsSpy.mock.calls[0]?.[1]).toEqual(depEntries);
      const saved1 = JSON.parse(mem.store.get(mirrorJobPlanKey(basePlan.jobId))!) as MirrorJobPlan;
      expect(saved1.writtenKeys).toEqual([
        "existing/index.html",
        "p0/index.html",
        "p1/index.html",
        "u/extra.html",
      ]);
      expect(q.sentSingles[0]).toMatchObject({
        type: "mirror:render-batch",
        data: { jobId: basePlan.jobId, offset: 2 },
      });

      // Empty depEntries skips syncPageInputDepsInR2 on next batch.
      renderSpy.mockResolvedValueOnce({
        writtenKeys: [],
        unchangedKeys: ["p2/index.html"],
        failedKeys: [],
        hashes: {},
        depEntries: [],
      });
      await processMirrorRenderBatch(env, { ...data, offset: 2 });
      expect(depsSpy).toHaveBeenCalledTimes(1);
      const saved2 = JSON.parse(mem.store.get(mirrorJobPlanKey(basePlan.jobId))!) as MirrorJobPlan;
      expect(saved2.writtenKeys).toContain("p2/index.html");
      expect(q.sentSingles[1]).toMatchObject({ type: "mirror:finalize" });
    } finally {
      renderSpy.mockRestore();
      depsSpy.mockRestore();
    }
  });
});

test("render batches respect UTF-8 byte limits and omit oversized site settings", async () => {
  const paths = Array.from({ length: 40 }, (_, i) => `/post/${i}`);
  const plan = makePreparedPlan(paths);
  const spy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue(plan);
  try {
    for (const size of [9500, 12000]) {
      plan.preloadedSite = { siteName: "界".repeat(size) } as PreparedMirrorPlan["preloadedSite"];
      const mem = createInMemoryBucket();
      const q = createFakeQueue();
      await dispatchMirrorSyncChunked(makeEnv(mem.bucket, q.binding, 2), "https://example.com", {
        scope: "deps",
        paths,
      });
      expect(q.sentBatches.flat()).toHaveLength(20);
      for (const batch of q.sentBatches) {
        expect(new TextEncoder().encode(JSON.stringify(batch)).byteLength).toBeLessThan(250_000);
      }
      if (size === 9500) expect(q.sentBatches.length).toBeGreaterThan(1);
      else expect(q.sentBatches.flat()[0]!.body).not.toHaveProperty("data.preloadedSite");
    }
  } finally {
    spy.mockRestore();
  }
});
