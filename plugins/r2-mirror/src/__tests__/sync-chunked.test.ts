import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fastReaderMod from "@openrin/blog-core/fast-reader";
import { DEFAULT_R2_CACHE_CONFIG, type PublicSiteConfig } from "@openrin/contracts";
import { Kernel } from "@openrin/plugin-kernel";
import type { RinEnv } from "@openrin/server";
import * as webHostMod from "@openrin/web-host";
import { publicPathToR2Key } from "../mirror/paths.ts";
import * as planMod from "../mirror/plan.ts";
import * as renderMod from "../mirror/render.ts";
import * as storageMod from "../mirror/storage.ts";
import {
  dispatchMirrorSyncChunked,
  processMirrorFinalize,
  processMirrorRenderBatch,
} from "../mirror/sync-chunked.ts";
import * as finalizeMod from "../mirror/sync-chunked-finalize.ts";
import {
  CONCURRENCY,
  MANIFEST_KEY,
  MIRROR_BATCH_SIZE,
  MIRROR_DIRTY_KEY,
  type MirrorChunkReceipt,
  type MirrorJobPlan,
  type MirrorRenderBatchPayload,
  mirrorJobChunkKey,
  mirrorJobChunkPrefix,
  mirrorJobFinalizeLockKey,
  mirrorJobPlanKey,
  PROGRESS_KEY,
  resolveMirrorBatchSize,
  SUMMARY_KEY,
} from "../mirror/types.ts";
import { handleMirrorQueueBatch, registerMirrorKernelService } from "../server/mirror-hooks.ts";
import type { MirrorSyncHandler } from "../server/types.ts";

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
    DB: {
      prepare: () => ({
        bind() {
          return this;
        },
        first: async () => null,
        all: async () => ({ results: [] }),
        run: async () => ({ success: true, meta: { changes: 0 } }),
      }),
      batch: async () => [],
    } as unknown as D1Database,
    SITE_BUCKET: bucket,
    TASK_QUEUE: queue,
    SITE_ORIGIN: "https://blog.example.com",
  } as unknown as RinEnv;

  return { env, bucket, stored, getCalls, deleteCalls, sendCalls, sendBatchCalls };
}

describe("r2-mirror parallel fan-out chunked sync", () => {
  test("fans out 15 paths into 3 parallel chunks (6, 6, 3) in one sendBatch, handles out-of-order completion & exact-once inline finalize", async () => {
    expect(MIRROR_BATCH_SIZE).toBe(6);
    expect(CONCURRENCY).toBe(4);
    const { env, stored, getCalls, deleteCalls, sendCalls, sendBatchCalls } =
      createRealisticMockEnv({ listPageSize: 2 });

    // Seed dirty marker & stale keys to verify cleanup
    stored.set(
      MIRROR_DIRTY_KEY,
      JSON.stringify({ dirty: true, updatedAt: "2026-01-01T00:00:00.000Z" }),
    );
    stored.set("post/stale-1/index.html", "<html>old1</html>");
    stored.set("post/stale-2/index.html", "<html>old2</html>");

    const paths = Array.from({ length: 15 }, (_, i) => `/post/p-${i + 1}`);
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
    const renderSpy = spyOn(renderMod, "renderBatchToR2Detailed").mockImplementation(
      async (bucket, _env, _origin, batchPaths) => {
        const writtenKeys: string[] = [];
        for (const p of batchPaths) {
          const key = publicPathToR2Key(p);
          await bucket.put(key, `<html>${p}</html>`);
          writtenKeys.push(key);
        }
        return { writtenKeys, unchangedKeys: [], failedKeys: [], hashes: {} };
      },
    );
    const finalizeSpy = spyOn(finalizeMod, "processMirrorFinalize");
    spies.push(planSpy, r2CfgSpy, renderSpy, finalizeSpy);

    const dispatchRes = await dispatchMirrorSyncChunked(
      env,
      "https://blog.example.com",
      { scope: "full" },
      { trackProgress: true, startedAt: "2026-01-02T00:00:00.000Z" },
    );

    expect(dispatchRes).toEqual({ queued: true, written: 0, total: 15 });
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
    expect(chunkMsgs.map((m) => m.data.paths?.length)).toEqual([6, 6, 3]);
    const jobId = chunkMsgs[0]!.data.jobId;
    const planKey = mirrorJobPlanKey(jobId);
    expect(stored.has(planKey)).toBe(true);

    // Clear getCalls before running parallel chunk workers
    getCalls.length = 0;

    // Complete out-of-order: chunk 2, then chunk 0, then chunk 1 + a concurrent duplicate of chunk 1
    await processMirrorRenderBatch(env, chunkMsgs[2]!.data);
    expect(finalizeSpy).toHaveBeenCalledTimes(0);
    expect(sendCalls).toHaveLength(0);

    await processMirrorRenderBatch(env, chunkMsgs[0]!.data);
    expect(finalizeSpy).toHaveBeenCalledTimes(0);
    expect(sendCalls).toHaveLength(0);
    // Zero planKey reads while non-final chunks run
    expect(getCalls.filter((k) => k === planKey)).toHaveLength(0);

    // Run chunk 1 twice concurrently to verify atomic conditional-put lock runs inline finalize EXACTLY ONCE
    deleteCalls.length = 0;
    await Promise.all([
      processMirrorRenderBatch(env, chunkMsgs[1]!.data),
      processMirrorRenderBatch(env, chunkMsgs[1]!.data),
    ]);

    // Zero extra D1 r2Cache reads during chunk processing!
    expect(r2CfgSpy).toHaveBeenCalledTimes(1);
    // Finalize ran INLINE with zero extra mirror:finalize queue hop!
    expect(sendCalls).toHaveLength(0);
    expect(finalizeSpy).toHaveBeenCalledTimes(1);

    // Stale keys bulk-deleted in one native array delete call
    expect(deleteCalls.some((c) => Array.isArray(c) && c.includes("post/stale-1/index.html"))).toBe(
      true,
    );
    expect(stored.has("post/stale-1/index.html")).toBe(false);
    expect(stored.has("post/stale-2/index.html")).toBe(false);

    // Manifest has all 15 rendered keys with zero losses
    const manifest = JSON.parse(stored.get(MANIFEST_KEY)!) as {
      epoch: number;
      keys: string[];
      entryKeys: Record<string, string[]>;
    };
    expect(manifest.epoch).toBe(7);
    expect(manifest.keys).toHaveLength(15);
    for (const p of paths) {
      expect(manifest.keys).toContain(publicPathToR2Key(p));
    }

    // Compact summary matches manifest metadata
    const summary = JSON.parse(stored.get(SUMMARY_KEY)!) as {
      epoch: number;
      pageCount: number;
      updatedAt: string;
    };
    expect(summary.epoch).toBe(7);
    expect(summary.pageCount).toBe(15);
    expect(typeof summary.updatedAt).toBe("string");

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
    expect(progress.total).toBe(15);
    expect(progress.completed).toBe(15);
    expect(progress.written).toBe(15);
    expect(progress.deleted).toBe(2);

    // All temporary job artifacts (plan, lock, chunk receipts) cleaned up
    expect(stored.has(planKey)).toBe(false);
    expect(stored.has(mirrorJobFinalizeLockKey(jobId))).toBe(false);
    const leftoverReceipts = [...stored.keys()].filter((k) =>
      k.startsWith(mirrorJobChunkPrefix(jobId)),
    );
    expect(leftoverReceipts).toHaveLength(0);

    // Re-running finalize is an idempotent no-op
    await processMirrorFinalize(env, {
      jobId,
      origin: "https://blog.example.com",
      trackProgress: true,
    });
  });

  test("preserves legacy sequential { offset } payload compatibility", async () => {
    const { env, stored, sendCalls } = createRealisticMockEnv();
    const jobId = "legacy-job-1";
    const paths = Array.from({ length: 9 }, (_, i) => `/post/legacy-${i + 1}`);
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

    const renderSpy = spyOn(renderMod, "renderBatchToR2Detailed").mockImplementation(
      async (bucket, _env, _origin, batchPaths) => {
        const writtenKeys: string[] = [];
        for (const p of batchPaths) {
          const key = publicPathToR2Key(p);
          await bucket.put(key, `<html>${p}</html>`);
          writtenKeys.push(key);
        }
        return { writtenKeys, unchangedKeys: [], failedKeys: [], hashes: {} };
      },
    );
    spies.push(renderSpy);

    // First legacy batch: offset 0 -> renders 6, enqueues offset 6
    await processMirrorRenderBatch(env, {
      jobId,
      origin: "https://blog.example.com",
      offset: 0,
      trackProgress: true,
    });
    expect(sendCalls).toHaveLength(1);
    expect(sendCalls[0]).toMatchObject({
      type: "mirror:render-batch",
      data: { jobId, offset: 6 },
    });

    // Second legacy batch: offset 6 -> renders remaining 3, enqueues mirror:finalize
    await processMirrorRenderBatch(env, {
      jobId,
      origin: "https://blog.example.com",
      offset: 6,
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
    expect(manifest.keys).toHaveLength(9);
  });

  test("deleteR2KeysBulk falls back cleanly when bucket rejects array delete", async () => {
    const { bucket, stored } = createRealisticMockEnv({ rejectArrayDelete: true });
    stored.set("a/index.html", "a");
    stored.set("b/index.html", "b");
    stored.set("c/index.html", "c");

    await storageMod.deleteR2KeysBulk(bucket, ["a/index.html", "b/index.html", "c/index.html"]);
    expect(stored.size).toBe(0);
  });

  test("handleMirrorQueueBatch forwards parallel chunk payload and finalizes inline without extra queue hop", async () => {
    const { env, stored, sendCalls } = createRealisticMockEnv();
    const jobId = "hook-job-1";
    const planKey = mirrorJobPlanKey(jobId);
    const plan: MirrorJobPlan = {
      jobId,
      scope: "full",
      startedAt: "2026-01-02T00:00:00.000Z",
      epoch: 4,
      pathsToWrite: ["/post/a", "/post/b"],
      keysToDelete: [],
      writtenKeys: [],
      baseKeys: [],
      entryKeys: {},
      totalChunks: 1,
      totalPaths: 2,
    };
    stored.set(planKey, JSON.stringify(plan));

    const renderSpy = spyOn(renderMod, "renderBatchToR2Detailed").mockResolvedValue({
      writtenKeys: ["post/a/index.html", "post/b/index.html"],
      unchangedKeys: [],
      failedKeys: [],
      hashes: {},
    });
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
    expect(sendCalls).toHaveLength(0);
    expect(stored.has(planKey)).toBe(false);
    const manifest = JSON.parse(stored.get(MANIFEST_KEY)!) as { keys: string[] };
    expect(manifest.keys).toEqual(["post/a/index.html", "post/b/index.html"]);
  });

  test("does not eagerly render first batch for non-full non-trackProgress chunked syncs", async () => {
    const { env, stored, sendCalls, sendBatchCalls } = createRealisticMockEnv();
    const paths = Array.from({ length: 8 }, (_, i) => `/post/entry-${i + 1}`);
    const planSpy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue({
      scope: "entry",
      epoch: 10,
      pathsToWrite: paths,
      keysToDelete: [],
      baseKeys: [],
      entryKeys: {},
    });
    const r2CfgSpy = spyOn(storageMod, "readMirrorR2CacheConfig").mockResolvedValue(
      DEFAULT_R2_CACHE_CONFIG,
    );
    const renderSpy = spyOn(renderMod, "renderBatchToR2").mockResolvedValue([]);
    const purgeSpy = spyOn(storageMod, "purgeCloudflareZoneUrls").mockResolvedValue(0);
    spies.push(planSpy, r2CfgSpy, renderSpy, purgeSpy);

    const res = await dispatchMirrorSyncChunked(
      env,
      "https://blog.example.com",
      { scope: "entry", entryId: 1 },
      { trackProgress: false },
    );

    expect(res).toEqual({ queued: true, written: 0, total: 8 });
    expect(renderSpy).toHaveBeenCalledTimes(0);
    expect(purgeSpy).toHaveBeenCalledTimes(0);
    expect(sendCalls).toHaveLength(0);
    expect(sendBatchCalls).toHaveLength(1);
    const chunkMsgs = sendBatchCalls[0]!.map(
      (m) => m.body as { type: string; data: MirrorRenderBatchPayload },
    );
    expect(chunkMsgs.map((m) => m.data.paths?.length)).toEqual([6, 2]);
    expect(chunkMsgs.map((m) => m.data.initialOffset)).toEqual([0, 0]);
    const savedPlan = JSON.parse(
      stored.get(mirrorJobPlanKey(chunkMsgs[0]!.data.jobId))!,
    ) as MirrorJobPlan;
    expect(savedPlan.writtenKeys).toEqual([]);
    expect(savedPlan.initialWrittenCount).toBe(0);
  });

  test("resolveMirrorBatchSize defaults to 6 and clamps RIN_MIRROR_BATCH_SIZE to 2..32", () => {
    expect(resolveMirrorBatchSize()).toBe(6);
    expect(resolveMirrorBatchSize({ RIN_MIRROR_BATCH_SIZE: "" } as unknown as RinEnv)).toBe(6);
    expect(resolveMirrorBatchSize({ RIN_MIRROR_BATCH_SIZE: "16" } as unknown as RinEnv)).toBe(16);
    expect(resolveMirrorBatchSize({ RIN_MIRROR_BATCH_SIZE: "1" } as unknown as RinEnv)).toBe(2);
    expect(resolveMirrorBatchSize({ RIN_MIRROR_BATCH_SIZE: "0" } as unknown as RinEnv)).toBe(2);
    expect(resolveMirrorBatchSize({ RIN_MIRROR_BATCH_SIZE: "200" } as unknown as RinEnv)).toBe(32);
    expect(resolveMirrorBatchSize({ RIN_MIRROR_BATCH_SIZE: "abc" } as unknown as RinEnv)).toBe(6);
  });

  test("renderBatchToR2 shares a single preloadedSite across SSR and meta requests in the batch", async () => {
    const { env, bucket, stored } = createRealisticMockEnv();
    const fakeSite = {
      name: "Rin",
      cacheEpoch: 1,
      pageSize: 10,
      i18n: { defaultLocale: "zh-CN", enabledLocales: ["zh-CN"] },
      modules: {},
    } as unknown as PublicSiteConfig;

    const siteSpy = spyOn(webHostMod, "fetchSiteContextWithConfig").mockResolvedValue(fakeSite);
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(
      async () =>
        new Response("<html>ok</html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    );
    const metaSpy = spyOn(webHostMod, "handleMetaRequest").mockImplementation(
      async () =>
        new Response("<xml/>", {
          status: 200,
          headers: { "Content-Type": "application/xml; charset=utf-8" },
        }),
    );
    spies.push(siteSpy, ssrSpy, metaSpy);

    const written = await renderMod.renderBatchToR2(
      bucket,
      env,
      "https://blog.example.com",
      ["/", "/post/hello", "/sitemap.xml"],
      undefined,
      DEFAULT_R2_CACHE_CONFIG,
    );

    expect(written).toEqual(["index.html", "post/hello/index.html", "sitemap.xml"]);
    expect(siteSpy).toHaveBeenCalledTimes(1);
    expect(ssrSpy).toHaveBeenCalledTimes(2);
    expect(ssrSpy.mock.calls[0]?.[3]).toEqual({ preloadedSite: fakeSite });
    expect(ssrSpy.mock.calls[1]?.[3]).toEqual({ preloadedSite: fakeSite });
    expect(metaSpy).toHaveBeenCalledTimes(1);
    expect(metaSpy.mock.calls[0]?.[3]).toEqual({ preloadedSite: fakeSite });
    expect(stored.has("index.html")).toBe(true);
    expect(stored.has("sitemap.xml")).toBe(true);
  });

  test("registerMirrorKernelService dispatches full sync directly (inline for small sites, direct chunk fan-out for large sites)", async () => {
    // 1. Small site (<= batchSize) finishes inline with zero queue hops
    {
      const { env, sendCalls, sendBatchCalls } = createRealisticMockEnv();
      const kernel = new Kernel();
      registerMirrorKernelService(kernel);
      const mirrorSync = kernel.service("mirrorSync" as never) as unknown as MirrorSyncHandler;

      const planSpy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue({
        scope: "full",
        epoch: 1,
        pathsToWrite: ["/", "/post/a"],
        keysToDelete: ["old/index.html"],
        baseKeys: [],
        entryKeys: {},
      });
      const r2CfgSpy = spyOn(storageMod, "readMirrorR2CacheConfig").mockResolvedValue(
        DEFAULT_R2_CACHE_CONFIG,
      );
      const renderSpy = spyOn(renderMod, "renderBatchToR2Detailed").mockResolvedValue({
        writtenKeys: ["index.html", "post/a/index.html"],
        unchangedKeys: [],
        failedKeys: [],
        hashes: {},
      });
      spies.push(planSpy, r2CfgSpy, renderSpy);

      const res = await mirrorSync("https://blog.example.com", env, { background: true });
      expect(res.ok).toBe(true);
      expect(res.background).toBe(false);
      expect(res.accepted).toBeUndefined();
      expect(res.written).toBe(2);
      expect(res.deleted).toBe(1);
      expect(sendCalls).toHaveLength(0);
      expect(sendBatchCalls).toHaveLength(0);

      planSpy.mockRestore();
      r2CfgSpy.mockRestore();
      renderSpy.mockRestore();
    }

    // 2. Large site (> batchSize) fans out render-batch chunks directly without mirror:sync hop
    {
      const { env, sendCalls, sendBatchCalls } = createRealisticMockEnv();
      const kernel = new Kernel();
      registerMirrorKernelService(kernel);
      const mirrorSync = kernel.service("mirrorSync" as never) as unknown as MirrorSyncHandler;

      const paths = Array.from({ length: 30 }, (_, i) => `/post/p-${i + 1}`);
      const planSpy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue({
        scope: "full",
        epoch: 2,
        pathsToWrite: paths,
        keysToDelete: [],
        baseKeys: [],
        entryKeys: {},
      });
      const r2CfgSpy = spyOn(storageMod, "readMirrorR2CacheConfig").mockResolvedValue(
        DEFAULT_R2_CACHE_CONFIG,
      );
      spies.push(planSpy, r2CfgSpy);

      const res = await mirrorSync("https://blog.example.com", env, { background: true });
      expect(res.ok).toBe(true);
      expect(res.accepted).toBe(true);
      expect(res.background).toBe(true);
      expect((res.job as { total: number }).total).toBe(30);
      expect(sendCalls).toHaveLength(0);
      expect(sendBatchCalls).toHaveLength(1);
      expect(sendBatchCalls[0]).toHaveLength(5);
    }
  });

  test("prepareMirrorPlan limits pure static page updates to localized page paths and /sitemap.xml", async () => {
    const { env, stored } = createRealisticMockEnv();
    stored.set(
      MANIFEST_KEY,
      JSON.stringify({
        epoch: 5,
        keys: ["index.html", "archive/index.html", "about/index.html", "en/about/index.html"],
        entryKeys: {
          "42": ["about/index.html", "en/about/index.html"],
          "99": ["post/old-post/index.html", "en/post/old-post/index.html"],
        },
      }),
    );

    const fakeSite = {
      cacheEpoch: 6,
      pageSize: 10,
      i18n: { defaultLocale: "zh-CN", enabledLocales: ["zh-CN", "en"] },
      modules: { moments: true, friends: true },
    } as unknown as PublicSiteConfig;
    const siteSpy = spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(fakeSite);
    spies.push(siteSpy);

    const mockBatchResults = (
      entryRows: Array<{ id: number; slug: string; type: "post" | "page" }>,
    ) => {
      env.DB = {
        prepare: () => ({
          bind: () => ({}),
        }),
        batch: async () => [
          { results: [{ cnt: 25 }] },
          { results: [] },
          { results: entryRows },
          { results: [] },
        ],
      } as unknown as D1Database;
    };

    // 1. Pure static page edit -> only /about, /en/about, /sitemap.xml
    mockBatchResults([{ id: 42, slug: "about", type: "page" }]);
    const pagePlan = await planMod.prepareMirrorPlan(env, { scope: "entry", entryId: 42 });
    expect(pagePlan?.pathsToWrite).toEqual(["/about", "/en/about", "/sitemap.xml"]);
    expect(pagePlan?.keysToDelete).toEqual([]);

    // 2. Converting an existing post (manifest had post/...) to a page still rebuilds core listing/feeds
    mockBatchResults([{ id: 99, slug: "old-post", type: "page" }]);
    const convertedPlan = await planMod.prepareMirrorPlan(env, { scope: "entry", entryId: 99 });
    expect(convertedPlan?.pathsToWrite).toContain("/");
    expect(convertedPlan?.pathsToWrite).toContain("/archive");
    expect(convertedPlan?.pathsToWrite).toContain("/old-post");
    expect(convertedPlan?.keysToDelete).toEqual([
      "post/old-post/index.html",
      "en/post/old-post/index.html",
    ]);
  });

  test("retries transient sendBatch failures and falls back to send() when sendBatch keeps failing", async () => {
    const paths = Array.from({ length: 30 }, (_, i) => `/post/retry-${i + 1}`);
    const mockPlan = {
      scope: "full" as const,
      epoch: 8,
      pathsToWrite: paths,
      keysToDelete: [],
      baseKeys: [],
      entryKeys: {},
    };

    // 1. Transient failure succeeds on retry
    {
      const { env, stored } = createRealisticMockEnv();
      let batchAttempts = 0;
      env.TASK_QUEUE = {
        send: async () => {},
        sendBatch: async () => {
          batchAttempts += 1;
          if (batchAttempts === 1) throw new Error("transient queue timeout");
        },
      } as unknown as Queue<unknown>;
      const planSpy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue(mockPlan);
      const r2CfgSpy = spyOn(storageMod, "readMirrorR2CacheConfig").mockResolvedValue(
        DEFAULT_R2_CACHE_CONFIG,
      );
      spies.push(planSpy, r2CfgSpy);

      const res = await dispatchMirrorSyncChunked(
        env,
        "https://blog.example.com",
        { scope: "full" },
        { trackProgress: true, retryDelayMs: 0 },
      );
      expect(res.queued).toBe(true);
      expect(batchAttempts).toBe(2);
      const progress = JSON.parse(stored.get(PROGRESS_KEY)!) as { status: string };
      expect(progress.status).toBe("running");
      planSpy.mockRestore();
      r2CfgSpy.mockRestore();
    }

    // 2. Persistent sendBatch failure falls back to individual send() calls
    {
      const { env, sendCalls } = createRealisticMockEnv();
      let batchAttempts = 0;
      env.TASK_QUEUE = {
        send: async (msg: unknown) => {
          sendCalls.push(msg);
        },
        sendBatch: async () => {
          batchAttempts += 1;
          throw new Error("sendBatch unavailable");
        },
      } as unknown as Queue<unknown>;
      const planSpy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue(mockPlan);
      const r2CfgSpy = spyOn(storageMod, "readMirrorR2CacheConfig").mockResolvedValue(
        DEFAULT_R2_CACHE_CONFIG,
      );
      spies.push(planSpy, r2CfgSpy);

      const res = await dispatchMirrorSyncChunked(
        env,
        "https://blog.example.com",
        { scope: "full" },
        { trackProgress: true, retryDelayMs: 0 },
      );
      expect(res.queued).toBe(true);
      expect(batchAttempts).toBe(2);
      expect(sendCalls).toHaveLength(5);
      planSpy.mockRestore();
      r2CfgSpy.mockRestore();
    }
  });

  test("marks progress failed, cleans orphan job plan, and throws AppError(502) when all queue enqueues fail", async () => {
    const { env, stored } = createRealisticMockEnv();
    const paths = Array.from({ length: 30 }, (_, i) => `/post/fail-${i + 1}`);
    env.TASK_QUEUE = {
      send: async () => {
        throw new Error("Queue Storage Limit Exceeded");
      },
      sendBatch: async () => {
        throw new Error("Queue Storage Limit Exceeded");
      },
    } as unknown as Queue<unknown>;
    const planSpy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue({
      scope: "full",
      epoch: 9,
      pathsToWrite: paths,
      keysToDelete: [],
      baseKeys: [],
      entryKeys: {},
    });
    const r2CfgSpy = spyOn(storageMod, "readMirrorR2CacheConfig").mockResolvedValue(
      DEFAULT_R2_CACHE_CONFIG,
    );
    spies.push(planSpy, r2CfgSpy);

    let thrown: unknown;
    try {
      await dispatchMirrorSyncChunked(
        env,
        "https://blog.example.com",
        { scope: "full" },
        { trackProgress: true, startedAt: "2026-01-02T00:00:00.000Z", retryDelayMs: 0 },
      );
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as { status?: number }).status).toBe(502);
    expect((thrown as Error).message).toContain("Queue Storage Limit Exceeded");

    const progress = JSON.parse(stored.get(PROGRESS_KEY)!) as {
      status: string;
      finishedAt: string | null;
      error?: string;
    };
    expect(progress.status).toBe("failed");
    expect(progress.finishedAt).toBeTruthy();
    expect(progress.error).toContain("Queue Storage Limit Exceeded");

    const orphanPlans = [...stored.keys()].filter(
      (k) => k.startsWith("_rin_mirror_job_") && k.endsWith(".json"),
    );
    expect(orphanPlans).toHaveLength(0);
  });

  test("finalizeSmallMirrorPlan preserves prior manifest keys for failed keys on full sync unless in keysToDelete", async () => {
    const { env, bucket, stored } = createRealisticMockEnv();
    stored.set(
      MIRROR_DIRTY_KEY,
      JSON.stringify({ dirty: true, updatedAt: "2026-01-01T00:00:00.000Z" }),
    );
    stored.set("post/fail-existing/index.html", "<html>prev</html>");
    stored.set("post/deleted/index.html", "<html>old</html>");

    const plan: planMod.PreparedMirrorPlan = {
      scope: "full",
      epoch: 11,
      pathsToWrite: ["/", "/post/same", "/post/fail-existing", "/post/fail-new"],
      keysToDelete: ["post/deleted/index.html"],
      baseKeys: [],
      prevKeys: [
        "index.html",
        "post/same/index.html",
        "post/fail-existing/index.html",
        "post/deleted/index.html",
      ],
      entryKeys: { "1": ["post/fail-existing/index.html"] },
      prevHashes: {
        "index.html": "hash-index-old",
        "post/same/index.html": "hash-same",
        "post/fail-existing/index.html": "hash-fail-existing",
        "post/deleted/index.html": "hash-deleted",
      },
    };

    await finalizeMod.finalizeSmallMirrorPlan(
      bucket,
      env,
      "https://blog.example.com",
      plan,
      ["index.html"],
      {
        startedAt: "2026-01-02T00:00:00.000Z",
        trackProgress: true,
        unchangedKeys: ["post/same/index.html"],
        failedKeys: [
          "post/fail-existing/index.html",
          "post/fail-new/index.html",
          "post/deleted/index.html",
        ],
        hashes: {
          "index.html": "hash-index-new",
          "post/same/index.html": "hash-same",
        },
      },
    );

    const manifest = JSON.parse(stored.get(MANIFEST_KEY)!) as {
      epoch: number;
      keys: string[];
      hashes: Record<string, string>;
    };
    expect(manifest.epoch).toBe(11);
    expect(manifest.keys).toEqual([
      "index.html",
      "post/fail-existing/index.html",
      "post/same/index.html",
    ]);
    expect(manifest.hashes).toEqual({
      "index.html": "hash-index-new",
      "post/same/index.html": "hash-same",
      "post/fail-existing/index.html": "hash-fail-existing",
    });
    expect(stored.has("post/deleted/index.html")).toBe(false);
    expect(stored.has("post/fail-existing/index.html")).toBe(true);
    expect(stored.has(MIRROR_DIRTY_KEY)).toBe(true);

    const progress = JSON.parse(stored.get(PROGRESS_KEY)!) as {
      status: string;
      error?: string;
    };
    expect(progress.status).toBe("failed");
    expect(progress.error).toContain("Failed to render 3 page(s)");
  });

  test("processMirrorFinalize preserves prior manifest keys for chunk failed keys on full sync (both via plan.prevKeys and fallback manifest)", async () => {
    // 1. With plan.prevKeys carried on MirrorJobPlan
    {
      const { env, stored } = createRealisticMockEnv();
      const jobId = "finalize-failed-with-prev-keys";
      stored.set(
        MIRROR_DIRTY_KEY,
        JSON.stringify({ dirty: true, updatedAt: "2026-01-01T00:00:00.000Z" }),
      );
      stored.set("post/fail-chunk/index.html", "<html>existing</html>");
      stored.set("post/deleted/index.html", "<html>stale</html>");

      const plan: MirrorJobPlan = {
        jobId,
        scope: "full",
        startedAt: "2026-01-02T00:00:00.000Z",
        epoch: 12,
        pathsToWrite: ["/", "/post/same", "/post/fail-chunk", "/post/fail-new"],
        keysToDelete: ["post/deleted/index.html"],
        writtenKeys: [],
        baseKeys: [],
        prevKeys: [
          "index.html",
          "post/same/index.html",
          "post/fail-chunk/index.html",
          "post/deleted/index.html",
        ],
        entryKeys: {},
        prevHashes: {
          "index.html": "hash-index-old",
          "post/same/index.html": "hash-same",
          "post/fail-chunk/index.html": "hash-fail-chunk",
          "post/deleted/index.html": "hash-deleted",
        },
        totalChunks: 2,
        totalPaths: 4,
      };
      stored.set(mirrorJobPlanKey(jobId), JSON.stringify(plan));

      const receipt0: MirrorChunkReceipt = {
        chunkIndex: 0,
        writtenKeys: ["index.html"],
        unchangedKeys: ["post/same/index.html"],
        hashes: {
          "index.html": "hash-index-new",
          "post/same/index.html": "hash-same",
        },
        processed: 2,
      };
      const receipt1: MirrorChunkReceipt = {
        chunkIndex: 1,
        writtenKeys: [],
        failedKeys: [
          "post/fail-chunk/index.html",
          "post/fail-new/index.html",
          "post/deleted/index.html",
        ],
        processed: 2,
      };
      stored.set(mirrorJobChunkKey(jobId, 0), JSON.stringify(receipt0));
      stored.set(mirrorJobChunkKey(jobId, 1), JSON.stringify(receipt1));

      await processMirrorFinalize(env, {
        jobId,
        origin: "https://blog.example.com",
        trackProgress: true,
      });

      const manifest = JSON.parse(stored.get(MANIFEST_KEY)!) as {
        keys: string[];
        hashes: Record<string, string>;
      };
      expect(manifest.keys).toEqual([
        "index.html",
        "post/fail-chunk/index.html",
        "post/same/index.html",
      ]);
      expect(manifest.hashes).toEqual({
        "index.html": "hash-index-new",
        "post/same/index.html": "hash-same",
        "post/fail-chunk/index.html": "hash-fail-chunk",
      });
      expect(stored.has("post/deleted/index.html")).toBe(false);
      expect(stored.has("post/fail-chunk/index.html")).toBe(true);
      expect(stored.has(MIRROR_DIRTY_KEY)).toBe(true);
      const progress = JSON.parse(stored.get(PROGRESS_KEY)!) as { status: string };
      expect(progress.status).toBe("failed");
    }

    // 2. Without plan.prevKeys (fallback to existing R2 manifest)
    {
      const { env, stored } = createRealisticMockEnv();
      const jobId = "finalize-failed-fallback-manifest";
      stored.set(
        MANIFEST_KEY,
        JSON.stringify({
          epoch: 12,
          keys: ["index.html", "post/fail-fallback/index.html", "post/deleted/index.html"],
          entryKeys: {},
          hashes: {
            "index.html": "hash-index-old",
            "post/fail-fallback/index.html": "hash-fail-fallback",
            "post/deleted/index.html": "hash-deleted",
          },
        }),
      );

      const plan: MirrorJobPlan = {
        jobId,
        scope: "full",
        startedAt: "2026-01-02T00:00:00.000Z",
        epoch: 13,
        pathsToWrite: ["/", "/post/fail-fallback"],
        keysToDelete: ["post/deleted/index.html"],
        writtenKeys: [],
        baseKeys: [],
        entryKeys: {},
        prevHashes: {
          "index.html": "hash-index-old",
          "post/fail-fallback/index.html": "hash-fail-fallback",
          "post/deleted/index.html": "hash-deleted",
        },
        totalChunks: 1,
        totalPaths: 2,
      };
      stored.set(mirrorJobPlanKey(jobId), JSON.stringify(plan));
      stored.set(
        mirrorJobChunkKey(jobId, 0),
        JSON.stringify({
          chunkIndex: 0,
          writtenKeys: ["index.html"],
          failedKeys: ["post/fail-fallback/index.html"],
          hashes: { "index.html": "hash-index-new" },
          processed: 2,
        } satisfies MirrorChunkReceipt),
      );

      await processMirrorFinalize(env, {
        jobId,
        origin: "https://blog.example.com",
        trackProgress: false,
      });

      const manifest = JSON.parse(stored.get(MANIFEST_KEY)!) as {
        epoch: number;
        keys: string[];
        hashes: Record<string, string>;
      };
      expect(manifest.epoch).toBe(13);
      expect(manifest.keys).toEqual(["index.html", "post/fail-fallback/index.html"]);
      expect(manifest.hashes).toEqual({
        "index.html": "hash-index-new",
        "post/fail-fallback/index.html": "hash-fail-fallback",
      });
    }

    // 3. dispatchMirrorSyncChunked persists plan.prevKeys onto stored MirrorJobPlan
    {
      const { env, stored, sendBatchCalls } = createRealisticMockEnv();
      const paths = Array.from({ length: 8 }, (_, i) => `/post/p-${i + 1}`);
      const planSpy = spyOn(planMod, "prepareMirrorPlan").mockResolvedValue({
        scope: "full",
        epoch: 14,
        pathsToWrite: paths,
        keysToDelete: ["post/old/index.html"],
        baseKeys: [],
        prevKeys: ["index.html", "post/p-1/index.html", "post/old/index.html"],
        entryKeys: {},
      });
      const r2CfgSpy = spyOn(storageMod, "readMirrorR2CacheConfig").mockResolvedValue(
        DEFAULT_R2_CACHE_CONFIG,
      );
      spies.push(planSpy, r2CfgSpy);

      await dispatchMirrorSyncChunked(env, "https://blog.example.com", { scope: "full" });
      const firstMsg = sendBatchCalls[0]![0]!.body as { data: MirrorRenderBatchPayload };
      const savedPlan = JSON.parse(
        stored.get(mirrorJobPlanKey(firstMsg.data.jobId))!,
      ) as MirrorJobPlan;
      expect(savedPlan.prevKeys).toEqual([
        "index.html",
        "post/p-1/index.html",
        "post/old/index.html",
      ]);
    }
  });
});
