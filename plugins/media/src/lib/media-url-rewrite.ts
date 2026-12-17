import { prepareCacheEpochBumpStatement, SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { invalidateMetaSettingCaches } from "@openrin/server/meta";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { normalizeHttpUrl } from "@openrin/server/storage";
import { enqueueTask } from "@openrin/server/task-queue";
import { safeJsonParse } from "@openrin/server/utils";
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
import {
  runAssetsOrVariantsStage,
  runCommentsStage,
  runEntriesStage,
  runLightStage,
  runMomentsStage,
} from "./media-url-rewrite-stages.ts";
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
  opts?: { isFinalAttempt?: boolean },
): Promise<{ done: boolean; updatedCount: number }> {
  const stage: MediaUrlRewriteStage = data.stage ?? "assets";
  const offset = Math.max(0, Math.floor(Number(data.offset ?? 0)));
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
    let nextStage: MediaUrlRewriteStage | null = null;
    let nextOffset = 0;

    if (stage === "assets") {
      const res = await runAssetsOrVariantsStage(
        db,
        "media_assets",
        offset,
        targetHost,
        oldHostsSet,
      );
      updatedCount += res.updated;
      nextStage = res.hasMore ? "assets" : "variants";
      nextOffset = res.hasMore ? offset + 80 : 0;
    } else if (stage === "variants") {
      const res = await runAssetsOrVariantsStage(
        db,
        "media_variants",
        offset,
        targetHost,
        oldHostsSet,
      );
      updatedCount += res.updated;
      nextStage = res.hasMore ? "variants" : "light";
      nextOffset = res.hasMore ? offset + 80 : 0;
    } else if (stage === "light") {
      const updated = await runLightStage(db, {
        targetHost,
        oldHosts: [...oldHostsSet],
        siteOrigin,
      });
      updatedCount += updated;
      nextStage = "moments";
      nextOffset = 0;
    } else if (stage === "moments") {
      const res = await runMomentsStage(db, offset, {
        targetHost,
        oldHosts: [...oldHostsSet],
        siteOrigin,
      });
      updatedCount += res.updated;
      nextStage = res.hasMore ? "moments" : "comments";
      nextOffset = res.hasMore ? offset + 25 : 0;
    } else if (stage === "comments") {
      const res = await runCommentsStage(db, offset, {
        targetHost,
        oldHosts: [...oldHostsSet],
        siteOrigin,
      });
      updatedCount += res.updated;
      nextStage = res.hasMore ? "comments" : "entries";
      nextOffset = res.hasMore ? offset + 40 : 0;
    } else {
      const res = await runEntriesStage(db, offset, {
        targetHost,
        oldHosts: [...oldHostsSet],
        siteOrigin,
      });
      updatedCount += res.updated;
      if (res.hasMore) {
        nextStage = "entries";
        nextOffset = offset + 15;
      }
    }

    const nowIso = new Date().toISOString();
    if (nextStage) {
      await writeJobState(db, {
        status: "running",
        stage: nextStage,
        targetHost,
        updatedCount,
        startedAt,
        updatedAt: nowIso,
        finishedAt: null,
        error: null,
      });
      await enqueueTask(env, {
        type: MEDIA_URL_REWRITE_TASK,
        data: {
          stage: nextStage,
          offset: nextOffset,
          targetHost,
          oldHosts: [...oldHostsSet],
          siteOrigin,
          updatedCount,
          startedAt,
        } satisfies MediaUrlRewriteTaskData,
      });
      return { done: false, updatedCount };
    }

    await writeJobState(db, {
      status: "completed",
      stage: "entries",
      targetHost,
      updatedCount,
      startedAt,
      updatedAt: nowIso,
      finishedAt: nowIso,
      error: null,
    });
    if (updatedCount > 0) {
      await prepareCacheEpochBumpStatement(db, nowIso).run();
      invalidateMetaSettingCaches(db);
    }
    return { done: true, updatedCount };
  } catch (err) {
    if (opts?.isFinalAttempt) {
      const nowIso = new Date().toISOString();
      await writeJobState(db, {
        status: "failed",
        stage,
        targetHost,
        updatedCount,
        startedAt,
        updatedAt: nowIso,
        finishedAt: nowIso,
        error: err instanceof Error ? err.message : String(err),
      }).catch(() => {});
    }
    throw err;
  }
}
