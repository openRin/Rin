import type { RinD1Database } from "@openrin/contracts";
import { prepareCacheEpochBumpStatement, SETTING_KEYS } from "@openrin/core";
import type { QueueTaskJobHandle } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { invalidateMetaSettingCaches } from "@openrin/server/meta";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { normalizeHttpUrl } from "@openrin/server/storage";
import { enqueueTask } from "@openrin/server/task-queue";
import { safeJsonParse } from "@openrin/server/utils";
import {
  collectMediaRewriteContributors,
  MEDIA_REWRITE_HELPERS,
  type MediaEventEmitter,
} from "./media-hooks.ts";
import {
  isMediaUrlRewriteJobActive,
  MEDIA_URL_REWRITE_TASK,
  type MediaUrlRewriteJobState,
  type MediaUrlRewriteStage,
  type MediaUrlRewriteTaskData,
  readMediaUrlRewriteJob,
  startMediaUrlRewriteJob,
  writeJobState,
} from "./media-url-rewrite-job.ts";
import { runAssetsOrVariantsStage, runLightStage } from "./media-url-rewrite-stages.ts";
import { normalizeRewriteHosts } from "./media-url-rewrite-utils.ts";

export {
  extractLegacyHostFromAssetUrl,
  rewriteJsonValueMediaUrls,
  rewriteMediaUrlsInText,
  rewriteSingleMediaUrl,
} from "./media-url-rewrite-utils.ts";
export {
  isMediaUrlRewriteJobActive,
  MEDIA_URL_REWRITE_TASK,
  type MediaUrlRewriteJobState,
  type MediaUrlRewriteStage,
  type MediaUrlRewriteTaskData,
  readMediaUrlRewriteJob,
  startMediaUrlRewriteJob,
};

export async function runMediaUrlRewriteChunk(
  db: D1Database,
  env: RinEnv,
  data: MediaUrlRewriteTaskData,
  opts?: { isFinalAttempt?: boolean; emit?: MediaEventEmitter | null; job?: QueueTaskJobHandle },
): Promise<{ done: boolean; updatedCount: number }> {
  if (opts?.job && (await opts.job.isCancelled())) {
    return { done: true, updatedCount: Number(data.updatedCount ?? 0) || 0 };
  }
  const stage: MediaUrlRewriteStage = data.stage ?? "assets";
  const offset = Math.max(0, Math.floor(Number(data.offset ?? 0)));
  const useKeyset =
    typeof data.afterId === "number" && Number.isFinite(data.afterId) && data.afterId >= 0;
  const afterId = useKeyset ? Math.floor(data.afterId!) : undefined;
  let targetHost = normalizeHttpUrl(data.targetHost ?? "");
  if (data.targetHost === undefined) {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ?")
      .bind(SETTING_KEYS.STORAGE_S3)
      .first<{ value_json: string }>();
    const cfg = safeJsonParse<StoredStorageConfig>(row?.value_json, DEFAULT_STORAGE_S3);
    targetHost = normalizeHttpUrl(cfg.s3AccessHost ?? "");
  }
  const siteOrigin = normalizeHttpUrl(data.siteOrigin ?? env.SITE_ORIGIN ?? "");
  const oldHostsSet = new Set(normalizeRewriteHosts(data.oldHosts ?? [], targetHost));
  const startedAt = data.startedAt ?? new Date().toISOString();
  let updatedCount = Number.isFinite(Number(data.updatedCount)) ? Number(data.updatedCount) : 0;

  try {
    const oldHosts = [...oldHostsSet];
    const rewriteOpts = { targetHost, oldHosts, siteOrigin };
    const { chunkContributors } = await collectMediaRewriteContributors(db, opts?.emit);
    let nextStage: MediaUrlRewriteStage | null = null;
    let nextOffset = 0;
    let nextAfterId = 0;

    if (stage === "assets" || stage === "variants") {
      const res = await runAssetsOrVariantsStage(
        db,
        stage === "assets" ? "media_assets" : "media_variants",
        offset,
        targetHost,
        oldHostsSet,
        afterId,
      );
      updatedCount += res.updated;
      nextStage = res.hasMore ? stage : stage === "assets" ? "variants" : "light";
      nextOffset = res.hasMore ? (useKeyset ? 0 : offset + 80) : 0;
      nextAfterId = res.hasMore ? (res.lastId ?? afterId ?? 0) : 0;
    } else if (stage === "light") {
      updatedCount += await runLightStage(db, rewriteOpts, opts?.emit);
      nextStage = chunkContributors[0]?.id ?? null;
    } else {
      const currentIdx = chunkContributors.findIndex((c) => c.id === stage);
      if (currentIdx >= 0) {
        const current = chunkContributors[currentIdx]!;
        const nowIso = new Date().toISOString();
        const res = await current.run({
          db: db as unknown as RinD1Database,
          offset,
          afterId,
          nowIso,
          opts: rewriteOpts,
          helpers: MEDIA_REWRITE_HELPERS,
        });
        updatedCount += res.updated;
        if (res.hasMore) {
          nextStage = current.id;
          nextOffset = res.nextOffset;
          nextAfterId = res.lastId ?? afterId ?? 0;
        } else {
          nextStage = chunkContributors[currentIdx + 1]?.id ?? null;
        }
      }
    }

    const nowIso = new Date().toISOString();
    const jobBase: MediaUrlRewriteJobState = {
      status: nextStage ? "running" : "completed",
      stage: nextStage ?? stage,
      targetHost,
      updatedCount,
      startedAt,
      updatedAt: nowIso,
      finishedAt: nextStage ? null : nowIso,
      error: null,
    };
    await writeJobState(db, jobBase);
    if (nextStage) {
      await opts?.job?.setPhase(nextStage);
      if (opts?.job && (await opts.job.isCancelled())) {
        return { done: true, updatedCount };
      }
      await enqueueTask(env, {
        type: MEDIA_URL_REWRITE_TASK,
        data: {
          stage: nextStage,
          offset: nextOffset,
          afterId: nextAfterId,
          targetHost,
          oldHosts: [...oldHostsSet],
          siteOrigin,
          updatedCount,
          startedAt,
        } satisfies MediaUrlRewriteTaskData,
        ...(opts?.job
          ? { _job: { id: opts.job.id, generation: opts.job.generation, managed: true } }
          : {}),
      });
      return { done: false, updatedCount };
    }
    if (updatedCount > 0) {
      await prepareCacheEpochBumpStatement(db, nowIso).run();
      invalidateMetaSettingCaches(db);
      await opts?.job?.advance("completed", { cacheScope: "full" });
    } else {
      await opts?.job?.complete();
    }
    return { done: true, updatedCount };
  } catch (err) {
    if (opts?.isFinalAttempt) {
      const nowIso = new Date().toISOString();
      const errMsg = err instanceof Error ? err.message : String(err);
      await writeJobState(db, {
        status: "failed",
        stage,
        targetHost,
        updatedCount,
        startedAt,
        updatedAt: nowIso,
        finishedAt: nowIso,
        error: errMsg,
      }).catch((writeErr) => {
        console.error("[media-url-rewrite] Failed to persist failed job state:", writeErr);
      });
      await opts?.job?.fail(errMsg).catch((finishErr: unknown) => {
        console.warn("[media-url-rewrite] Failed to mark background job failed:", finishErr);
      });
    }
    throw err;
  }
}
