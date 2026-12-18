import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { DEFAULT_R2_CACHE_CONFIG } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import { publicPathToR2Key } from "../mirror/paths.ts";
import * as planMod from "../mirror/plan.ts";
import * as renderMod from "../mirror/render.ts";
import * as storageMod from "../mirror/storage.ts";
import {
  dispatchMirrorSyncChunked,
  processMirrorFinalize,
  processMirrorRenderBatch,
} from "../mirror/sync-chunked.ts";
import {
  MANIFEST_KEY,
  MIRROR_BATCH_SIZE,
  MIRROR_DIRTY_KEY,
  type MirrorJobPlan,
  type MirrorRenderBatchPayload,
  mirrorJobChunkPrefix,
  mirrorJobFinalizeLockKey,
  mirrorJobPlanKey,
  PROGRESS_KEY,
} from "../mirror/types.ts";
import { handleMirrorQueueBatch } from "../server/mirror-hooks.ts";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

interface MockR2Options {
  listPageSize?: number;
  rejectArrayDelete?: boolean;
}

function createRealisticMockEnv(opts?: MockR2Options) {
  const stored = new Map<string, string>();
  const etags = new Map<string, string>();
  let etagSeq = 0;
  const getCalls: string[] = [];
  const deleteCalls: Array<string | string[]> = [];
  const sendCalls: unknown[] = [];
  const sendBatchCalls: Array<Array<{ body: unknown }>> = [];

  const bucket = {
    get: async (key: string) => {
      getCalls.push(key);
      const val = stored.get(key);
      if (val === undefined) return null;
      return {
        key,
        etag: etags.get(key) ?? "etag-0",
        text: async () => val,
      };
    },
    put: async (
      key: string,
      val: string | Uint8Array,
      putOpts?: { onlyIf?: { etagDoesNotMatch?: string; etagMatches?: string } },
    ) => {
      if (putOpts?.onlyIf?.etagDoesNotMatch === "*" && stored.has(key)) {
        return null;
      }
      if (putOpts?.onlyIf?.etagMatches && etags.get(key) !== putOpts.onlyIf.etagMatches) {
        return null;
      }
      const nextEtag = `etag-${++etagSeq}`;
      stored.set(key, typeof val === "string" ? val : new TextDecoder().decode(val));
      etags.set(key, nextEtag);
      return { key, etag: nextEtag };
    },
    delete: async (keys: string | string[]) => {
      deleteCalls.push(Array.isArray(keys) ? [...keys] : keys);
      if (Array.isArray(keys)) {
        if (opts?.rejectArrayDelete) {
          throw new TypeError("Mock bucket does not support array delete");
        }
        for (const k of keys) {
          stored.delete(k);
          etags.delete(k);
        }
      } else {
        stored.delete(keys);
        etags.delete(keys);
      }
    },
    head: async () => null,
    list: async (listOpts?: { prefix?: string; cursor?: string }) => {
      const prefix = listOpts?.prefix ?? "";
      const matching = [...stored.keys()].filter((k) => k.startsWith(prefix)).sort();
      const pageSize = opts?.listPageSize ?? 1000;
      const start = listOpts?.cursor ? Number(listOpts.cursor) : 0;
      const slice = matching.slice(start, start + pageSize);
      const nextOffset = start + slice.length;
      const truncated = nextOffset < matching.length;
      return {
        objects: slice.map((key) => ({ key })),
        truncated,
        cursor: truncated ? String(nextOffset) : undefined,
        delimitedPrefixes: [],
      };
    },
    createMultipartUpload: async () => ({}),
  } as unknown as R2Bucket;

  const queue = {
    send: async (msg: unknown) => {
      sendCalls.push(msg);
    },
    sendBatch: async (batch: Array<{ body: unknown }>) => {
      sendBatchCalls.push(batch);
    },
  } as unknown as Queue<unknown>;

  const env = {
    DB: { prepare: () => ({}), batch: async () => [] } as unknown as D1Database,
    SITE_BUCKET: bucket,
    TASK_QUEUE: queue,
    SITE_ORIGIN: "https://blog.example.com",
  } as unknown as RinEnv;

  return { env, bucket, stored, getCalls, deleteCalls, sendCalls, sendBatchCalls };
}

describe("r2-mirror parallel fan-out chunked sync", () => {
  test("fans out 30 paths into 3 parallel chunks (12, 12, 6) in one sendBatch, handles out-of-order completion & exact-once finalize", async () => {
    expect(MIRROR_BATCH_SIZE).toBe(12);
    const { env, stored, getCalls, deleteCalls, sendCalls, sendBatchCalls } =
      createRealisticMockEnv({ listPageSize: 2 });

    // Seed dirty marker & stale keys to verify cleanup
    stored.set(
      MIRROR_DIRTY_KEY,
      JSON.stringify({ dirty: true, updatedAt: "2026-01-01T00:00:00.000Z" }),
    );
    stored.set("post/stale-1/index.html", "<html>old1</html>");
    stored.set("post/stale-2/index.html", "<html>old2</html>");

    const paths = Array.from({ length: 30 }, (_, i) => `/post/p-${i + 1}`);
    const planSpy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue({
      scope: "full",
      epoch: 7,
      pathsToWrite: paths,
      keysToDelete: ["post/stale-1/index.html", "post/stale-2/index.html"],
      baseKeys: [],
      entryKeys: { "1": ["post/p-1/index.html"] },
    });
    const r2CfgSpy = spyOn(storageMod, "readMirrorR2CacheConfig").mockResolvedValue(
      DEFAULT_R2_CACHE_CONFIG,
    );
    const renderSpy = spyOn(renderMod, "renderBatchToR2").mockImplementation(
      async (bucket, _env, _origin, batchPaths) => {
        const written: string[] = [];
        for (const p of batchPaths) {
          const key = publicPathToR2Key(p);
          await bucket.put(key, `<html>${p}</html>`);
          written.push(key);
        }
        return written;
      },
    );
    spies.push(planSpy, r2CfgSpy, renderSpy);

    const dispatchRes = await dispatchMirrorSyncChunked(
      env,
      "https://blog.example.com",
      { scope: "full" },
      { trackProgress: true, startedAt: "2026-01-02T00:00:00.000Z" },
    );

    expect(dispatchRes).toEqual({ queued: true, written: 0 });
    expect(r2CfgSpy).toHaveBeenCalledTimes(1);
    expect(sendBatchCalls).toHaveLength(1);
    expect(sendBatchCalls[0]).toHaveLength(3);
    expect(sendCalls).toHaveLength(0);

    const chunkMsgs = sendBatchCalls[0]!.map(
      (m) => m.body as { type: string; data: MirrorRenderBatchPayload },
    );
    expect(chunkMsgs.map((m) => m.type)).toEqual([
      "mirror:render-batch",
      "mirror:render-batch",
      "mirror:render-batch",
    ]);
    expect(chunkMsgs.map((m) => m.data.chunkIndex)).toEqual([0, 1, 2]);
    expect(chunkMsgs.map((m) => m.data.paths?.length)).toEqual([12, 12, 6]);
    const jobId = chunkMsgs[0]!.data.jobId;
    const planKey = mirrorJobPlanKey(jobId);
    expect(stored.has(planKey)).toBe(true);

    // Clear getCalls before running parallel chunk workers
    getCalls.length = 0;

    // Complete out-of-order: chunk 2, then chunk 0, then chunk 1 + a concurrent duplicate of chunk 1
    await processMirrorRenderBatch(env, chunkMsgs[2]!.data);
    expect(sendCalls).toHaveLength(0);

    await processMirrorRenderBatch(env, chunkMsgs[0]!.data);
    expect(sendCalls).toHaveLength(0);

    // Run chunk 1 twice concurrently to verify atomic conditional-put finalize lock
    await Promise.all([
      processMirrorRenderBatch(env, chunkMsgs[1]!.data),
      processMirrorRenderBatch(env, chunkMsgs[1]!.data),
    ]);

    // Zero planKey reads during parallel chunk processing!
    expect(getCalls.filter((k) => k === planKey)).toHaveLength(0);
    // Zero extra D1 r2Cache reads during chunk processing!
    expect(r2CfgSpy).toHaveBeenCalledTimes(1);
    // mirror:finalize enqueued EXACTLY ONCE despite concurrent finishers!
    expect(sendCalls).toHaveLength(1);
    const finalizeMsg = sendCalls[0] as {
      type: string;
      data: { jobId: string; origin: string; trackProgress?: boolean };
    };
    expect(finalizeMsg.type).toBe("mirror:finalize");
    expect(finalizeMsg.data.jobId).toBe(jobId);
    expect(stored.has(mirrorJobFinalizeLockKey(jobId))).toBe(true);

    // Run finalize
    deleteCalls.length = 0;
    await processMirrorFinalize(env, finalizeMsg.data);

    // Stale keys bulk-deleted in one native array delete call
    expect(deleteCalls.some((c) => Array.isArray(c) && c.includes("post/stale-1/index.html"))).toBe(
      true,
    );
    expect(stored.has("post/stale-1/index.html")).toBe(false);
    expect(stored.has("post/stale-2/index.html")).toBe(false);

    // Manifest has all 30 rendered keys with zero losses
    const manifest = JSON.parse(stored.get(MANIFEST_KEY)!) as {
      epoch: number;
      keys: string[];
      entryKeys: Record<string, string[]>;
    };
    expect(manifest.epoch).toBe(7);
    expect(manifest.keys).toHaveLength(30);
    for (const p of paths) {
      expect(manifest.keys).toContain(publicPathToR2Key(p));
    }

    // Dirty marker cleared
    expect(stored.has(MIRROR_DIRTY_KEY)).toBe(false);

    // Progress marked completed with accurate counts
    const progress = JSON.parse(stored.get(PROGRESS_KEY)!) as {
      status: string;
      total: number;
      completed: number;
      written: number;
      deleted: number;
    };
    expect(progress.status).toBe("completed");
    expect(progress.total).toBe(30);
    expect(progress.completed).toBe(30);
    expect(progress.written).toBe(30);
    expect(progress.deleted).toBe(2);

    // All temporary job artifacts (plan, lock, chunk receipts) cleaned up
    expect(stored.has(planKey)).toBe(false);
    expect(stored.has(mirrorJobFinalizeLockKey(jobId))).toBe(false);
    const leftoverReceipts = [...stored.keys()].filter((k) =>
      k.startsWith(mirrorJobChunkPrefix(jobId)),
    );
    expect(leftoverReceipts).toHaveLength(0);

    // Re-running finalize is an idempotent no-op
    await processMirrorFinalize(env, finalizeMsg.data);
  });

  test("preserves legacy sequential { offset } payload compatibility", async () => {
    const { env, stored, sendCalls } = createRealisticMockEnv();
    const jobId = "legacy-job-1";
    const paths = Array.from({ length: 15 }, (_, i) => `/post/legacy-${i + 1}`);
    const plan: MirrorJobPlan = {
      jobId,
      scope: "full",
      startedAt: "2026-01-02T00:00:00.000Z",
      epoch: 3,
      pathsToWrite: paths,
      keysToDelete: [],
      writtenKeys: [],
      baseKeys: [],
      entryKeys: {},
    };
    stored.set(mirrorJobPlanKey(jobId), JSON.stringify(plan));

    const renderSpy = spyOn(renderMod, "renderBatchToR2").mockImplementation(
      async (bucket, _env, _origin, batchPaths) => {
        const written: string[] = [];
        for (const p of batchPaths) {
          const key = publicPathToR2Key(p);
          await bucket.put(key, `<html>${p}</html>`);
          written.push(key);
        }
        return written;
      },
    );
    spies.push(renderSpy);

    // First legacy batch: offset 0 -> renders 12, enqueues offset 12
    await processMirrorRenderBatch(env, {
      jobId,
      origin: "https://blog.example.com",
      offset: 0,
      trackProgress: true,
    });
    expect(sendCalls).toHaveLength(1);
    expect(sendCalls[0]).toMatchObject({
      type: "mirror:render-batch",
      data: { jobId, offset: 12 },
    });

    // Second legacy batch: offset 12 -> renders remaining 3, enqueues mirror:finalize
    await processMirrorRenderBatch(env, {
      jobId,
      origin: "https://blog.example.com",
      offset: 12,
      trackProgress: true,
    });
    expect(sendCalls).toHaveLength(2);
    expect(sendCalls[1]).toMatchObject({
      type: "mirror:finalize",
      data: { jobId },
    });

    await processMirrorFinalize(env, {
      jobId,
      origin: "https://blog.example.com",
      trackProgress: true,
    });
    const manifest = JSON.parse(stored.get(MANIFEST_KEY)!) as { keys: string[] };
    expect(manifest.keys).toHaveLength(15);
  });

  test("deleteR2KeysBulk falls back cleanly when bucket rejects array delete", async () => {
    const { bucket, stored } = createRealisticMockEnv({ rejectArrayDelete: true });
    stored.set("a/index.html", "a");
    stored.set("b/index.html", "b");
    stored.set("c/index.html", "c");

    await storageMod.deleteR2KeysBulk(bucket, ["a/index.html", "b/index.html", "c/index.html"]);
    expect(stored.size).toBe(0);
  });

  test("handleMirrorQueueBatch forwards parallel chunk payload to processMirrorRenderBatch without reading planKey", async () => {
    const { env, stored, getCalls, sendCalls } = createRealisticMockEnv();
    const jobId = "hook-job-1";
    const planKey = mirrorJobPlanKey(jobId);
    const renderSpy = spyOn(renderMod, "renderBatchToR2").mockResolvedValue([
      "post/a/index.html",
      "post/b/index.html",
    ]);
    spies.push(renderSpy);

    let acked = false;
    const msg = {
      id: "m1",
      timestamp: new Date(),
      attempts: 1,
      body: {
        type: "mirror:render-batch",
        data: {
          jobId,
          origin: "https://blog.example.com",
          chunkIndex: 0,
          totalChunks: 1,
          paths: ["/post/a", "/post/b"],
          totalPaths: 2,
          initialOffset: 0,
          startedAt: "2026-01-02T00:00:00.000Z",
          r2Cache: DEFAULT_R2_CACHE_CONFIG,
          trackProgress: true,
        },
      },
      ack: () => {
        acked = true;
      },
      retry: () => {
        throw new Error("should not retry");
      },
    } as unknown as Message<unknown>;

    await handleMirrorQueueBatch(
      {
        queue: "rin-tasks",
        messages: [msg],
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as MessageBatch<unknown>,
      env,
      async () => ({ invalidated: false }),
    );

    expect(acked).toBe(true);
    expect(renderSpy).toHaveBeenCalledTimes(1);
    expect(getCalls.filter((k) => k === planKey)).toHaveLength(0);
    expect(stored.has(`${mirrorJobChunkPrefix(jobId)}0000.json`)).toBe(true);
    expect(sendCalls).toHaveLength(1);
    expect(sendCalls[0]).toMatchObject({ type: "mirror:finalize", data: { jobId } });
  });
});
