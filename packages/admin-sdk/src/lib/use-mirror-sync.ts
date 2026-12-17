import type { MirrorStatusDTO, MirrorSyncJobDTO } from "@openrin/contracts";
import { toast } from "@openrin/ui";
import { computed, ref } from "vue";
import { coreApi } from "./core-api.ts";
import { registerMirrorRebuildHandler } from "./http.ts";
import { useAdminI18n } from "./i18n.ts";
import { toastApiError } from "./ui-utils.ts";

const mirrorStatus = ref<MirrorStatusDTO | null>(null);
const startingSync = ref(false);
let loaded = false;
let inflightLoad: Promise<MirrorStatusDTO | null> | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let wasRunning = false;

const activeJob = computed<MirrorSyncJobDTO | null>(() => mirrorStatus.value?.job ?? null);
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

function schedulePoll() {
  stopPolling();
  pollTimer = setTimeout(() => {
    void refreshMirrorStatus();
  }, 1200);
}

function handleJobTransition(next: MirrorStatusDTO | null) {
  const job = next?.job ?? null;
  if (job?.status === "running") {
    wasRunning = true;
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

async function refreshMirrorStatus(): Promise<MirrorStatusDTO | null> {
  try {
    const next = await coreApi.getMirrorStatus();
    mirrorStatus.value = next;
    loaded = true;
    handleJobTransition(next);
    return next;
  } catch {
    stopPolling();
    return mirrorStatus.value;
  }
}

export async function loadMirrorStatus(force = false): Promise<MirrorStatusDTO | null> {
  if (loaded && !force) {
    return mirrorStatus.value;
  }
  if (inflightLoad && !force) {
    return inflightLoad;
  }
  inflightLoad = refreshMirrorStatus().finally(() => {
    inflightLoad = null;
  });
  return inflightLoad;
}

export function setInitialMirrorStatus(next: MirrorStatusDTO | null): void {
  mirrorStatus.value = next;
  loaded = next !== null;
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
  mirrorStatus.value = {
    ...mirrorStatus.value,
    needsRebuild: true,
    dirtyUpdatedAt: new Date().toISOString(),
  };
  if (!wasDirty && !syncingMirror.value) {
    const { t } = useAdminI18n();
    toast.info(t("adminSettings.mirrorRebuildRequiredToast"));
  }
}

registerMirrorRebuildHandler(markMirrorNeedsRebuild);

export async function triggerMirrorSync(): Promise<void> {
  if (syncingMirror.value) return;
  const { t } = useAdminI18n();
  startingSync.value = true;
  try {
    const res = await coreApi.syncMirror({ background: true });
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
    await refreshMirrorStatus();
  } catch (err) {
    wasRunning = false;
    toastApiError(err, t("adminSettings.mirrorSyncFailed"));
  } finally {
    startingSync.value = false;
  }
}

export function resetMirrorSyncForTest(): void {
  stopPolling();
  mirrorStatus.value = null;
  startingSync.value = false;
  loaded = false;
  inflightLoad = null;
  wasRunning = false;
}

export function useMirrorSync() {
  return {
    mirrorStatus,
    syncingMirror,
    mirrorJob: activeJob,
    mirrorProgressPercent,
    loadMirrorStatus,
    setInitialMirrorStatus,
    markMirrorNeedsRebuild,
    triggerMirrorSync,
  };
}
