import {
  cachedGet,
  invalidateCache,
  mutateJson,
  refreshTaskSummary,
  setCache,
  taskSummaryState,
  toastApiError,
  useAdminI18n,
} from "@openrin/admin-runtime";
import type {
  MirrorStatusDTO,
  MirrorSyncJobDTO,
  MirrorSyncResponseDTO,
  RerenderStaleEntriesResponse,
} from "@openrin/blog-core/contracts";
import type { BackgroundJobDTO } from "@openrin/contracts";
import { toast } from "@openrin/ui";
import { computed, ref, watch } from "vue";

const MIRROR_STATUS_PATH = "/api/v1/admin/mirror/status";
const MIRROR_STATUS_CACHE_TTL_MS = 20_000;

interface BackgroundRerenderResponse extends Partial<RerenderStaleEntriesResponse> {
  queued?: boolean;
  jobId?: string;
  total?: number;
}

const mirrorStatus = ref<MirrorStatusDTO | null>(null);
const startingSync = ref(false);
let inflightStatus: Promise<MirrorStatusDTO | null> | null = null;
let wasActive = false;
let watcherBound = false;

function mapBackgroundJobToMirrorJob(job: BackgroundJobDTO): MirrorSyncJobDTO {
  const status: MirrorSyncJobDTO["status"] =
    job.status === "completed"
      ? "completed"
      : job.status === "failed" || job.status === "cancelled"
        ? "failed"
        : "running";
  const done = job.completed + job.skipped + job.failed;
  const durationMs =
    job.startedAt && job.finishedAt
      ? Math.max(0, Date.parse(job.finishedAt) - Date.parse(job.startedAt))
      : null;
  return {
    status,
    total: job.total,
    completed: done,
    written: job.completed,
    deleted: 0,
    purged: 0,
    startedAt: job.startedAt ?? job.createdAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt,
    durationMs: Number.isFinite(durationMs) ? durationMs : null,
    ...(job.lastError ? { error: job.lastError } : {}),
  };
}

const liveTaskJob = computed<BackgroundJobDTO | null>(
  () => taskSummaryState.activeJobs.find((j) => j.type === "mirror:sync") ?? null,
);

const activeJob = computed<MirrorSyncJobDTO | null>(() => {
  if (liveTaskJob.value) return mapBackgroundJobToMirrorJob(liveTaskJob.value);
  return mirrorStatus.value?.job ?? null;
});

const hasStaleEntries = computed(() => (mirrorStatus.value?.staleEntryCount ?? 0) > 0);
const syncingMirror = computed(
  () =>
    startingSync.value ||
    liveTaskJob.value?.status === "running" ||
    liveTaskJob.value?.status === "queued" ||
    activeJob.value?.status === "running",
);
const mirrorProgressPercent = computed(() => {
  const job = activeJob.value;
  if (!job || job.total <= 0) return 0;
  return Math.min(100, Math.round((job.completed / job.total) * 100));
});

function ensureTaskTransitionWatcher() {
  if (watcherBound) return;
  watcherBound = true;
  watch(
    () => liveTaskJob.value?.id ?? "",
    (nextId, prevId) => {
      if (nextId) {
        wasActive = true;
        invalidateCache(MIRROR_STATUS_PATH);
        return;
      }
      if (prevId || wasActive) {
        wasActive = false;
        void refreshMirrorStatus(true);
      }
    },
  );
}

async function refreshMirrorStatus(force = false): Promise<MirrorStatusDTO | null> {
  ensureTaskTransitionWatcher();
  if (inflightStatus) return inflightStatus;
  const req = (async () => {
    try {
      if (force) invalidateCache(MIRROR_STATUS_PATH);
      const next = await cachedGet<MirrorStatusDTO>(
        MIRROR_STATUS_PATH,
        force,
        MIRROR_STATUS_CACHE_TTL_MS,
      );
      mirrorStatus.value = next;
      if (next?.job?.status === "running") {
        wasActive = true;
      } else if (wasActive && next?.job && !liveTaskJob.value) {
        wasActive = false;
        const { t } = useAdminI18n();
        if (next.job.status === "completed") {
          toast.success(
            t("adminSettings.mirrorSynced", {
              written: next.job.written,
              durationMs: next.job.durationMs ?? 0,
            }),
          );
        } else if (next.job.status === "failed") {
          toast.error(next.job.error || t("adminSettings.mirrorSyncFailed"));
        }
      }
      return next;
    } catch {
      return mirrorStatus.value;
    } finally {
      inflightStatus = null;
    }
  })();
  inflightStatus = req;
  return req;
}

export async function loadMirrorStatus(force = false): Promise<MirrorStatusDTO | null> {
  return refreshMirrorStatus(force);
}

export function setInitialMirrorStatus(next: MirrorStatusDTO | null): void {
  ensureTaskTransitionWatcher();
  mirrorStatus.value = next;
  if (next === null) {
    startingSync.value = false;
    wasActive = false;
    inflightStatus = null;
    invalidateCache(MIRROR_STATUS_PATH);
    return;
  }
  if (next.job?.status !== "running") {
    setCache(MIRROR_STATUS_PATH, next);
    wasActive = false;
  } else {
    invalidateCache(MIRROR_STATUS_PATH);
    wasActive = true;
  }
}

export async function triggerMirrorSync(): Promise<void> {
  if (syncingMirror.value) return;
  const { t } = useAdminI18n();
  startingSync.value = true;
  invalidateCache(MIRROR_STATUS_PATH);
  try {
    const initialStale = mirrorStatus.value?.staleEntryCount ?? 0;
    if (initialStale > 0) {
      const rerenderRes = await mutateJson<BackgroundRerenderResponse>(
        "POST",
        "/api/v1/admin/entries/stale-renders/rerender?background=1",
        { forceMirrorFull: Boolean(mirrorStatus.value?.needsRebuild) },
      );
      if (rerenderRes.queued) {
        toast.info(t("adminSettings.mirrorSyncStarted"));
        void refreshTaskSummary(true);
        await refreshMirrorStatus(true);
        return;
      }
      if ((rerenderRes.failed ?? 0) > 0) {
        toast.error(t("adminSettings.mirrorSyncFailed"));
        await refreshMirrorStatus(true);
        return;
      }
    }

    const res = await mutateJson<MirrorSyncResponseDTO>(
      "POST",
      "/api/v1/admin/mirror/sync?background=1",
    );
    if (res.background && res.accepted) {
      wasActive = true;
      if (mirrorStatus.value) {
        mirrorStatus.value = {
          ...mirrorStatus.value,
          job: res.job ?? {
            status: "running",
            total: 0,
            completed: 0,
            written: 0,
            deleted: 0,
            purged: 0,
            startedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            finishedAt: null,
            durationMs: null,
          },
        };
      }
      invalidateCache(MIRROR_STATUS_PATH);
      toast.info(t("adminSettings.mirrorSyncStarted"));
      void refreshTaskSummary(true);
      return;
    }
    wasActive = false;
    toast.success(
      t("adminSettings.mirrorSynced", {
        written: res.written,
        durationMs: res.durationMs,
      }),
    );
    await refreshMirrorStatus(true);
    void refreshTaskSummary(true);
  } catch (err) {
    wasActive = false;
    toastApiError(err, t("adminSettings.mirrorSyncFailed"));
    void refreshMirrorStatus(true);
  } finally {
    startingSync.value = false;
  }
}

export function useMirrorSync() {
  ensureTaskTransitionWatcher();
  return {
    mirrorStatus,
    syncingMirror,
    mirrorJob: activeJob,
    mirrorProgressPercent,
    hasStaleEntries,
    loadMirrorStatus,
    setInitialMirrorStatus,
    triggerMirrorSync,
  };
}
