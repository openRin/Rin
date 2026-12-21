import type { BackgroundJobDTO, CacheNoticeDTO } from "@openrin/contracts";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { findActiveJobByDedupeKey } from "@openrin/server/task-manager";
import { readMirrorStatusSnapshot } from "../mirror/storage.ts";
import { hasRecentFailedMirrorFullJob } from "../mirror/task-job-sync.ts";
import { enqueueMirrorFullDebounced } from "./mirror-dispatch.ts";

export async function collectMirrorCacheNotices(input: {
  db: D1Database;
  env: RinEnv;
  origin: string;
  activeJobs?: readonly BackgroundJobDTO[];
  notices: CacheNoticeDTO[];
}): Promise<void> {
  const mirror = resolveMirrorBucket(input.env);
  if (!mirror) return;

  const providedActive = input.activeJobs;
  const [activeFull, activeTail] = providedActive
    ? [
        providedActive.find((j) => j.dedupeKey === "mirror:full") ?? null,
        providedActive.find((j) => j.dedupeKey === "mirror:tail") ?? null,
      ]
    : await Promise.all([
        findActiveJobByDedupeKey(input.db, "mirror:full"),
        findActiveJobByDedupeKey(input.db, "mirror:tail"),
      ]);
  const [snapshot, siteInitialized] = await Promise.all([
    readMirrorStatusSnapshot(mirror.bucket, {
      prefix: mirror.bindingName,
      bypassCache: !activeFull,
    }),
    readSetting<boolean>(input.db, SETTING_KEYS.SITE_INITIALIZED, false),
  ]);

  if (!snapshot.initialized) {
    const recentFailed = activeFull ? false : await hasRecentFailedMirrorFullJob(input.db);
    if (siteInitialized && !activeFull && !recentFailed && resolveTaskQueue(input.env)) {
      await enqueueMirrorFullDebounced(input.env, input.origin, "admin:auto-bootstrap", {
        immediate: true,
        supersedeActive: false,
        pathname: "/api/v1/admin/mirror/sync",
        method: "POST",
      }).catch((err) => console.warn("[mirror] auto-bootstrap failed:", err));
    }
    const progressJob = activeFull ?? (await findActiveJobByDedupeKey(input.db, "mirror:full"));
    input.notices.push({
      id: "r2-mirror:uninitialized",
      pluginId: "r2-mirror",
      tone: "warning",
      blocking: true,
      title: "adminSettings.mirrorNoticeInitTitle",
      description: "adminSettings.mirrorNoticeInitDesc",
      ...(progressJob
        ? {
            progress: {
              completed: progressJob.completed + progressJob.skipped + progressJob.failed,
              total: progressJob.total,
              phase: progressJob.phase || "full",
              indeterminate: progressJob.status !== "running" || progressJob.total <= 1,
            },
          }
        : {
            action: {
              label: "adminSettings.mirrorNoticeSyncNow",
              endpoint: "/api/v1/admin/mirror/sync?background=1",
              method: "POST",
              kind: "sync",
            },
          }),
      detailTab: "cache",
    });
    return;
  }

  const scheduled =
    activeFull?.status === "scheduled"
      ? activeFull
      : activeTail?.status === "scheduled"
        ? activeTail
        : null;
  if (scheduled) {
    input.notices.push({
      id: `r2-mirror:scheduled:${scheduled.id}`,
      pluginId: "r2-mirror",
      tone: "info",
      title:
        scheduled.dedupeKey === "mirror:full"
          ? "adminSettings.mirrorNoticeScheduledFullTitle"
          : "adminSettings.mirrorNoticeScheduledTailTitle",
      description: "adminSettings.mirrorNoticeScheduledDesc",
      runAfter: scheduled.runAfter,
      action: {
        label: "adminSettings.mirrorNoticeRunNow",
        endpoint: `/api/v1/admin/tasks/${encodeURIComponent(scheduled.id)}/run-now`,
        method: "POST",
        kind: "run-now",
      },
      detailTab: "cache",
    });
    return;
  }

  if (snapshot.needsRebuild && !activeFull) {
    input.notices.push({
      id: "r2-mirror:needs-rebuild",
      pluginId: "r2-mirror",
      tone: "warning",
      title: "adminSettings.mirrorNoticeStaleTitle",
      description: "adminSettings.mirrorNoticeStaleDesc",
      action: {
        label: "adminSettings.mirrorRebuildNow",
        endpoint: "/api/v1/admin/mirror/sync?background=1",
        method: "POST",
        kind: "sync",
      },
      detailTab: "cache",
    });
  }
}

export async function handleMirrorRunNow(input: {
  env: RinEnv;
  job: BackgroundJobDTO;
  origin: string;
}): Promise<boolean> {
  if (input.job.type !== "mirror:sync") return false;
  const queue = resolveTaskQueue(input.env);
  if (!queue) return false;
  const meta = input.job.meta ?? {};
  const isFull = input.job.dedupeKey === "mirror:full" || meta.scope === "full";
  const rawPaths = Array.isArray(meta.paths) ? meta.paths : [];
  const paths = rawPaths.filter((p): p is string => typeof p === "string" && Boolean(p));
  const data =
    !isFull && paths.length > 0
      ? {
          origin: input.origin,
          pathname: "/api/v1/admin/mirror/sync",
          method: "POST",
          scope: "deps" as const,
          paths,
        }
      : {
          origin: input.origin,
          pathname: "/api/v1/admin/mirror/sync",
          method: "POST",
          scope: "full" as const,
          tier: "full" as const,
          trackProgress: true,
        };
  await queue.binding.send({
    type: "mirror:sync",
    data,
    _job: { id: input.job.id, generation: input.job.generation, managed: true },
  });
  return true;
}
