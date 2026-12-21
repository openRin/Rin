import { toastApiError, useAdminI18n, usePolling } from "@openrin/admin-runtime";
import type {
  BatchTranslateEntriesResponse,
  BatchTranslateJobStatus,
  BatchTranslateTaskDTO,
} from "@openrin/blog-core/contracts";
import { toast } from "@openrin/ui";
import { computed, onBeforeUnmount, ref } from "vue";
import { entriesApi } from "./api.ts";

export function useBatchTranslate(options: { onComplete: () => Promise<void> | void }) {
  const { t } = useAdminI18n();
  const queueBound = ref(false);
  const translateJob = ref<BatchTranslateJobStatus | null>(null);
  const browserRunning = ref(false);
  const cancelling = ref(false);
  let cancelRequested = false;
  let pollFailures = 0;
  const MAX_POLL_FAILURES = 3;

  const { start: startTranslatePoll, stop: stopTranslatePoll } = usePolling(
    pollTranslateStatus,
    3000,
  );

  const isTranslating = computed(
    () => browserRunning.value || translateJob.value?.status === "running",
  );
  const translateDoneCount = computed(() => {
    const j = translateJob.value;
    return j ? j.completed + j.skipped + j.failed : 0;
  });
  const translatePercent = computed(() => {
    const total = translateJob.value?.total ?? 0;
    if (total <= 0) return 0;
    return Math.min(100, Math.round((translateDoneCount.value / total) * 100));
  });

  async function finishJobToast(job: BatchTranslateJobStatus | null) {
    await options.onComplete();
    if (!job) return;
    if (job.failed > 0) {
      toast.error(
        t("adminEntries.batchTranslateDoneWithErrors", {
          completed: job.completed,
          failed: job.failed,
        }),
      );
    } else {
      toast.success(t("adminEntries.batchTranslateDone", { completed: job.completed }));
    }
  }

  async function pollTranslateStatus() {
    try {
      const res = await entriesApi.getBatchTranslateStatus();
      pollFailures = 0;
      queueBound.value = res.queueBound;
      const prevStatus = translateJob.value?.status;
      translateJob.value = res.job;
      if (res.job && res.job.status !== "running") {
        stopTranslatePoll();
        if (prevStatus === "running") {
          await finishJobToast(res.job);
        }
      }
    } catch (err) {
      pollFailures += 1;
      if (pollFailures >= MAX_POLL_FAILURES) {
        stopTranslatePoll();
        toastApiError(err, t("adminEntries.batchTranslateFailed"));
      }
    }
  }

  function applyStatus(status: { job: BatchTranslateJobStatus | null; queueBound: boolean }) {
    queueBound.value = status.queueBound;
    translateJob.value = status.job;
    if (status.job?.status === "running" && status.job.mode !== "browser") {
      pollFailures = 0;
      startTranslatePoll();
    }
  }

  async function runBrowserChunks(jobId: string, tasks: readonly BatchTranslateTaskDTO[]) {
    browserRunning.value = true;
    cancelRequested = false;
    let idx = 0;
    const workers = Array.from({ length: Math.min(2, tasks.length) }, async () => {
      while (!cancelRequested && idx < tasks.length) {
        const task = tasks[idx++]!;
        try {
          const stepRes = await entriesApi.runBatchTranslateStep({ jobId, ...task });
          if (stepRes.job && translateJob.value?.id === jobId) {
            translateJob.value = stepRes.job;
          }
        } catch {
          // Individual failure is tracked or continues cleanly to remaining items
        }
      }
    });
    await Promise.all(workers);
    browserRunning.value = false;
    if (cancelRequested) {
      await options.onComplete();
      return;
    }
    await finishJobToast(translateJob.value);
  }

  function handleBatchTranslateStarted(res: BatchTranslateEntriesResponse) {
    if (res.queuedTasks <= 0) return;
    const now = new Date().toISOString();
    translateJob.value = {
      id: res.jobId,
      mode: res.mode,
      status: "running",
      total: res.queuedTasks,
      completed: 0,
      failed: 0,
      skipped: 0,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
    };
    if (res.mode === "browser" && res.pendingTasks?.length) {
      void runBrowserChunks(res.jobId, res.pendingTasks);
      return;
    }
    pollFailures = 0;
    startTranslatePoll();
    void pollTranslateStatus();
  }

  async function cancelTranslation() {
    if (!isTranslating.value || cancelling.value) return;
    cancelling.value = true;
    cancelRequested = true;
    stopTranslatePoll();
    try {
      const res = await entriesApi.cancelBatchTranslate(translateJob.value?.id);
      translateJob.value = res.job;
      toast.info(t("adminEntries.batchTranslateCancelled"));
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      browserRunning.value = false;
      cancelling.value = false;
    }
  }

  onBeforeUnmount(() => {
    cancelRequested = true;
    stopTranslatePoll();
  });

  return {
    queueBound,
    translateJob,
    isTranslating,
    cancelling,
    translateDoneCount,
    translatePercent,
    applyStatus,
    handleBatchTranslateStarted,
    cancelTranslation,
  };
}
