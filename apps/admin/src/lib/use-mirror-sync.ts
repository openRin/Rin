import type { MirrorStatusDTO, MirrorSyncJobDTO } from "@openrin/contracts";
import { toast } from "@openrin/ui";
import { computed, onBeforeUnmount, ref } from "vue";
import { apiClient } from "./api-client.ts";
import { useAdminI18n } from "./i18n.ts";
import { toastApiError } from "./ui-utils.ts";

export function useMirrorSync() {
  const { t } = useAdminI18n();
  const mirrorStatus = ref<MirrorStatusDTO | null>(null);
  const startingSync = ref(false);
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let wasRunning = false;

  const activeJob = computed<MirrorSyncJobDTO | null>(() => mirrorStatus.value?.job ?? null);
  const isSyncing = computed(() => startingSync.value || activeJob.value?.status === "running");
  const progressPercent = computed(() => {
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

  async function refreshMirrorStatus() {
    try {
      const next = await apiClient.getMirrorStatus();
      mirrorStatus.value = next;
      handleJobTransition(next);
    } catch {
      stopPolling();
    }
  }

  function setInitialMirrorStatus(next: MirrorStatusDTO | null) {
    mirrorStatus.value = next;
    handleJobTransition(next);
  }

  async function triggerMirrorSync() {
    if (isSyncing.value) return;
    startingSync.value = true;
    try {
      const res = await apiClient.syncMirror({ background: true });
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

  onBeforeUnmount(stopPolling);

  return {
    mirrorStatus,
    syncingMirror: isSyncing,
    mirrorJob: activeJob,
    mirrorProgressPercent: progressPercent,
    setInitialMirrorStatus,
    triggerMirrorSync,
  };
}
