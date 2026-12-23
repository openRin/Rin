import type { BackgroundJobDTO, CacheNoticeDTO } from "@openrin/contracts";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveTaskQueue } from "@openrin/server/bindings";
import { findActiveJobByDedupeKey } from "@openrin/server/task-manager";
import { readMirrorStatusSnapshot } from "../mirror/storage.ts";
import { hasRecentFailedMirrorFullJob } from "../mirror/task-job-sync.ts";
import { adminSync, enqueueMirrorFullDebounced, fullSync } from "./mirror-dispatch.ts";
import { mergeMirrorIntent } from "./mirror-intent.ts";

const cacheNotice = { pluginId: "r2-mirror", detailTab: "cache" } as const;
const syncAction = {
  endpoint: `${adminSync.pathname}?background=1`,
  method: "POST",
  kind: "sync",
} as const;

export async function collectMirrorCacheNotices(input: {
  db: D1Database;
  env: RinEnv;
  origin: string;
  activeJobs?: readonly BackgroundJobDTO[];
  notices: CacheNoticeDTO[];
}): Promise<void> {
  const { db, env, origin, activeJobs, notices } = input;
  const mirror = resolveMirrorBucket(env);
  if (!mirror) return;

  const active = activeJobs
    ? activeJobs.find((job) => job.dedupeKey === "mirror:full")
    : await findActiveJobByDedupeKey(db, "mirror:full");
  const snapshot = await readMirrorStatusSnapshot(mirror.bucket, {
    prefix: mirror.bindingName,
    bypassCache: !active,
  });
  if (!snapshot.initialized) {
    if (
      !active &&
      resolveTaskQueue(env) &&
      (await readSetting<boolean>(db, SETTING_KEYS.SITE_INITIALIZED, false)) &&
      !(await hasRecentFailedMirrorFullJob(db))
    ) {
      await enqueueMirrorFullDebounced(env, origin, "admin:auto-bootstrap", {
        ...adminSync,
        immediate: true,
        supersedeActive: false,
      }).catch((err) => console.warn("[mirror] auto-bootstrap failed:", err));
    }
    const job = active ?? (await findActiveJobByDedupeKey(db, "mirror:full"));
    const notice: CacheNoticeDTO = {
      ...cacheNotice,
      tone: "warning",
      id: "r2-mirror:uninitialized",
      blocking: true,
      title: "adminSettings.mirrorNoticeInitTitle",
      description: "adminSettings.mirrorNoticeInitDesc",
    };
    if (job) {
      notice.progress = {
        completed: job.completed + job.skipped + job.failed,
        total: job.total,
        phase: job.phase || "full",
        indeterminate: job.status !== "running" || job.total <= 1,
      };
    } else {
      notice.action = { ...syncAction, label: "adminSettings.mirrorNoticeSyncNow" };
    }
    notices.push(notice);
    return;
  }
  if (active?.status === "scheduled") {
    notices.push({
      ...cacheNotice,
      tone: "info",
      id: `r2-mirror:scheduled:${active.id}`,
      title: "adminSettings.mirrorNoticeScheduledFullTitle",
      description: "adminSettings.mirrorNoticeScheduledDesc",
      runAfter: active.runAfter,
      action: {
        label: "adminSettings.mirrorNoticeRunNow",
        endpoint: `/api/v1/admin/tasks/${encodeURIComponent(active.id)}/run-now`,
        method: "POST",
        kind: "run-now",
      },
    });
  }
  if (snapshot.needsRebuild && !active) {
    notices.push({
      ...cacheNotice,
      tone: "warning",
      id: "r2-mirror:needs-rebuild",
      title: "adminSettings.mirrorNoticeStaleTitle",
      description: "adminSettings.mirrorNoticeStaleDesc",
      action: { ...syncAction, label: "adminSettings.mirrorRebuildNow" },
    });
  }
}

export async function handleMirrorRunNow(input: {
  env: RinEnv;
  job: BackgroundJobDTO;
  origin: string;
}): Promise<boolean> {
  const { env, job, origin } = input;
  const queue = resolveTaskQueue(env);
  if (job.type !== "mirror:sync" || !queue) return false;
  const { id, generation, dedupeKey } = job;
  const meta = job.meta ?? {};
  const intent = mergeMirrorIntent(meta);
  const full =
    dedupeKey === "mirror:full" ||
    intent.scope === "full" ||
    (!intent.paths?.length && !intent.structuralTables?.length && !intent.targets?.length);
  const scope = full
    ? { ...fullSync, ...(intent.d1Bookmark ? { d1Bookmark: intent.d1Bookmark } : {}) }
    : intent;
  await queue.binding.send({
    type: "mirror:sync",
    data: { origin, ...adminSync, ...scope },
    _job: { id, generation, managed: true },
  });
  return true;
}
