import {
  cachedGet,
  invalidateCache,
  mutateJson,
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
const RERENDER_BATCH_SIZE = 10;

export interface RerenderPhaseState {
  active: boolean;
  done: number;
  total: number;
}

const mirrorStatus = ref<MirrorStatusDTO | null>(null);
const startingSync = ref(false);
const rerenderPhase = ref<RerenderPhaseState>({ active: false, done: 0, total: 0 });
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let wasRunning = false;

const activeJob = computed<MirrorSyncJobDTO | null>(() => mirrorStatus.value?.job ?? null);
const hasStaleEntries = computed(() => (mirrorStatus.value?.staleEntryCount ?? 0) > 0);
const syncingMirror = computed(
  () => startingSync.value || rerenderPhase.value.active || activeJob.value?.status === "running",
);
const rerenderProgressPercent = computed(() => {
  const { done, total } = rerenderPhase.value;
  if (total <= 0) return 0;
  return Math.min(100, Math.round((done / total) * 100));
});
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

function schedulePoll() {
  stopPolling();
  pollTimer = setTimeout(() => {
    void refreshMirrorStatus(true);
  }, 1000);
}

function handleJobTransition(next: MirrorStatusDTO | null) {
  const job = next?.job ?? null;
  if (job?.status === "running") {
    wasRunning = true;
    invalidateCache(MIRROR_STATUS_PATH);
    schedulePoll();
    return;
  }
  stopPolling();
  if (wasRunning && job) {
    wasRunning = false;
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
  }
}

async function refreshMirrorStatus(force = false): Promise<MirrorStatusDTO | null> {
  try {
    if (force) {
      invalidateCache(MIRROR_STATUS_PATH);
    }
    const next = await cachedGet<MirrorStatusDTO>(
      MIRROR_STATUS_PATH,
      force,
      MIRROR_STATUS_CACHE_TTL_MS,
    );
    mirrorStatus.value = next;
    handleJobTransition(next);
    return next;
  } catch {
    stopPolling();
    return mirrorStatus.value;
  }
}

export async function loadMirrorStatus(force = false): Promise<MirrorStatusDTO | null> {
  return refreshMirrorStatus(force);
}

export function setInitialMirrorStatus(next: MirrorStatusDTO | null): void {
  mirrorStatus.value = next;
  if (next !== null && next.job?.status !== "running") {
    setCache(MIRROR_STATUS_PATH, next);
  } else {
    invalidateCache(MIRROR_STATUS_PATH);
  }
  handleJobTransition(next);
}

export function markMirrorNeedsRebuild(): void {
  if (!mirrorStatus.value) {
    void loadMirrorStatus(true);
    return;
  }
  if (!mirrorStatus.value.bound || !mirrorStatus.value.initialized) {
    return;
  }
  const wasDirty = Boolean(mirrorStatus.value.needsRebuild);
  const next: MirrorStatusDTO = {
    ...mirrorStatus.value,
    needsRebuild: true,
    dirtyUpdatedAt: new Date().toISOString(),
  };
  mirrorStatus.value = next;
  if (next.job?.status !== "running") {
    setCache(MIRROR_STATUS_PATH, next);
  }
  if (!wasDirty && !syncingMirror.value) {
    const { t } = useAdminI18n();
    toast.info(t("adminSettings.mirrorRebuildRequiredToast"));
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
      rerenderPhase.value = { active: true, done: 0, total: initialStale };
      let succeeded = 0;
      let failed = 0;
      while (true) {
        const batchRes = await mutateJson<RerenderStaleEntriesResponse>(
          "POST",
          "/api/v1/admin/entries/stale-renders/rerender",
          { batchSize: RERENDER_BATCH_SIZE },
        );
        succeeded += batchRes.processed;
        failed += batchRes.failed;
        const done = succeeded + failed;
        const total = Math.max(rerenderPhase.value.total, done + batchRes.remaining);
        rerenderPhase.value = { active: true, done, total };
        if (mirrorStatus.value) {
          mirrorStatus.value = {
            ...mirrorStatus.value,
            staleEntryCount: batchRes.remaining,
          };
        }
        if (failed > 0) {
          rerenderPhase.value = { active: false, done, total };
          toast.error(
            t("adminSettings.mirrorRerenderPartialFailed", {
              completed: succeeded,
              failed,
            }),
          );
          await refreshMirrorStatus(true);
          return;
        }
        if (batchRes.remaining === 0 || batchRes.processed === 0) {
          break;
        }
      }
      rerenderPhase.value = { active: false, done: 0, total: 0 };
    }

    const res = await mutateJson<MirrorSyncResponseDTO>(
      "POST",
      "/api/v1/admin/mirror/sync?background=1",
    );
    if (res.background && res.accepted) {
      wasRunning = true;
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
  } catch (err) {
    const failedInRerender = rerenderPhase.value.active;
    rerenderPhase.value = { active: false, done: 0, total: 0 };
    wasRunning = false;
    stopPolling();
    toastApiError(
      err,
      t(failedInRerender ? "adminSettings.mirrorRerenderFailed" : "adminSettings.mirrorSyncFailed"),
    );
    void refreshMirrorStatus(true);
  } finally {
    startingSync.value = false;
  }
}

export function resetMirrorSyncForTest(): void {
  stopPolling();
  mirrorStatus.value = null;
  startingSync.value = false;
  rerenderPhase.value = { active: false, done: 0, total: 0 };
  wasRunning = false;
  invalidateCache(MIRROR_STATUS_PATH);
}

export function useMirrorSync() {
  return {
    mirrorStatus,
    syncingMirror,
    mirrorJob: activeJob,
    mirrorProgressPercent,
    rerenderPhase,
    rerenderProgressPercent,
    hasStaleEntries,
    loadMirrorStatus,
    setInitialMirrorStatus,
    markMirrorNeedsRebuild,
    triggerMirrorSync,
  };
}
