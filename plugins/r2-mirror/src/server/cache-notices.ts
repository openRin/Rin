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
  notices: CacheNoticeDTO[];
}): Promise<void> {
  const mirror = resolveMirrorBucket(input.env);
  if (!mirror) return;

  const [snapshot, siteInitialized, activeFull, activeTail] = await Promise.all([
    readMirrorStatusSnapshot(mirror.bucket, { prefix: mirror.bindingName }),
    readSetting<boolean>(input.db, SETTING_KEYS.SITE_INITIALIZED, false),
    findActiveJobByDedupeKey(input.db, "mirror:full"),
    findActiveJobByDedupeKey(input.db, "mirror:tail"),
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
      title: "R2 static cache is initializing",
      description:
        "Public pages served via R2 Mirror may return 404 until the initial build finishes.",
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
              label: "Sync Now",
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
          ? "Site-wide cache refresh scheduled"
          : "Derived pages cache refresh scheduled",
      description:
        "Recent changes will sync automatically after the quiet window. Click Refresh Now to apply immediately.",
      runAfter: scheduled.runAfter,
      action: {
        label: "Refresh Now",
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
      title: "Static page cache needs refresh",
      description:
        "Previous cache sync was incomplete or site-wide changes are pending. Trigger a refresh to keep R2 pages consistent.",
      action: {
        label: "Refresh Static Cache",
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
  const rawIds = Array.isArray(meta.entryIds) ? meta.entryIds : [];
  const entryIds = rawIds.map((n) => Number(n)).filter((n) => Number.isSafeInteger(n) && n > 0);
  const data = isFull
    ? {
        origin: input.origin,
        pathname: "/api/v1/admin/mirror/sync",
        method: "POST",
        cacheScopeHeader: "full",
        tier: "full",
        trackProgress: true,
      }
    : entryIds.length > 0
      ? {
          origin: input.origin,
          pathname: "/api/v1/admin/entries",
          method: "PUT",
          cacheScopeHeader: `entry:${entryIds.join(",")}`,
          entryIds,
          tier: "tail",
        }
      : {
          origin: input.origin,
          pathname: "/api/v1/admin/plugins",
          method: "POST",
          cacheScopeHeader: typeof meta.pluginId === "string" ? `plugin:${meta.pluginId}` : "full",
        };
  await queue.binding.send({
    type: "mirror:sync",
    data,
    _job: { id: input.job.id, generation: input.job.generation, managed: true },
  });
  return true;
}
