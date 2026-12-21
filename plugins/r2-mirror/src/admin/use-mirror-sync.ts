import {
  cachedGet,
  invalidateCache,
  mutateJson,
  refreshTaskSummary,
  setCache,
  toastApiError,
  useAdminI18n,
} from "@openrin/admin-runtime";
import type {
  MirrorStatusDTO,
  MirrorSyncJobDTO,
  MirrorSyncResponseDTO,
  RerenderStaleEntriesResponse,
} from "@openrin/blog-core/contracts";
import { toast } from "@openrin/ui";
import { computed, ref } from "vue";

const MIRROR_STATUS_PATH = "/api/v1/admin/mirror/status";
const MIRROR_STATUS_CACHE_TTL_MS = 20_000;

interface BackgroundRerenderResponse extends Partial<RerenderStaleEntriesResponse> {
  queued?: boolean;
  jobId?: string;
  total?: number;
}

const mirrorStatus = ref<MirrorStatusDTO | null>(null);
const startingSync = ref(false);
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let inflightStatus: Promise<MirrorStatusDTO | null> | null = null;
let wasRunning = false;
let pendingStartUntilMs = 0;
let consecutiveErrors = 0;

const activeJob = computed<MirrorSyncJobDTO | null>(() => mirrorStatus.value?.job ?? null);
const hasStaleEntries = computed(() => (mirrorStatus.value?.staleEntryCount ?? 0) > 0);
const syncingMirror = computed(() => startingSync.value || activeJob.value?.status === "running");
const mirrorProgressPercent = computed(() => {
  const job = activeJob.value;
  if (!job || job.total <= 0) return 0;
  return Math.min(100, Math.round((job.completed / job.total) * 100));
});

function stopPolling() {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function schedulePoll(delayMs = 1500) {
  stopPolling();
  pollTimer = setTimeout(() => {
    void refreshMirrorStatus(true);
  }, delayMs);
}

function handleJobTransition(next: MirrorStatusDTO | null) {
  const job = next?.job ?? null;
  if (job?.status === "running") {
    wasRunning = true;
    consecutiveErrors = 0;
    pendingStartUntilMs = 0;
    invalidateCache(MIRROR_STATUS_PATH);
    schedulePoll();
    return;
  }
  if (
    wasRunning &&
    Date.now() < pendingStartUntilMs &&
    job?.status !== "completed" &&
    job?.status !== "failed"
  ) {
    schedulePoll();
    return;
  }
  stopPolling();
  if (wasRunning && job) {
    wasRunning = false;
    pendingStartUntilMs = 0;
    const { t } = useAdminI18n();
    if (job.status === "completed") {
      toast.success(
        t("adminSettings.mirrorSynced", {
          written: job.written,
          durationMs: job.durationMs ?? 0,
        }),
      );
    } else if (job.status === "failed") {
      toast.error(job.error || t("adminSettings.mirrorSyncFailed"));
    }
    void refreshTaskSummary(true);
  }
}

async function refreshMirrorStatus(force = false): Promise<MirrorStatusDTO | null> {
  if (inflightStatus) return inflightStatus;
  const req = (async () => {
    try {
      if (force) {
        invalidateCache(MIRROR_STATUS_PATH);
      }
      const next = await cachedGet<MirrorStatusDTO>(
        MIRROR_STATUS_PATH,
        force,
        MIRROR_STATUS_CACHE_TTL_MS,
      );
      consecutiveErrors = 0;
      mirrorStatus.value = next;
      handleJobTransition(next);
      return next;
    } catch {
      if (wasRunning && consecutiveErrors < 3) {
        consecutiveErrors += 1;
        schedulePoll(1500 * 2 ** consecutiveErrors);
      } else {
        stopPolling();
      }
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
  mirrorStatus.value = next;
  if (next === null) {
    stopPolling();
    startingSync.value = false;
    wasRunning = false;
    pendingStartUntilMs = 0;
    consecutiveErrors = 0;
    inflightStatus = null;
    invalidateCache(MIRROR_STATUS_PATH);
    return;
  }
  if (next.job?.status !== "running") {
    setCache(MIRROR_STATUS_PATH, next);
  } else {
    invalidateCache(MIRROR_STATUS_PATH);
  }
  handleJobTransition(next);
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
      wasRunning = true;
      pendingStartUntilMs = Date.now() + 6_000;
      consecutiveErrors = 0;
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
      schedulePoll();
      return;
    }
    wasRunning = false;
    toast.success(
      t("adminSettings.mirrorSynced", {
        written: res.written,
        durationMs: res.durationMs,
      }),
    );
    await refreshMirrorStatus(true);
    void refreshTaskSummary(true);
  } catch (err) {
    wasRunning = false;
    stopPolling();
    toastApiError(err, t("adminSettings.mirrorSyncFailed"));
    void refreshMirrorStatus(true);
  } finally {
    startingSync.value = false;
  }
}

export function useMirrorSync() {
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
