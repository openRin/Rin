import { ApiClientError, useAdminI18n } from "@openrin/admin-runtime";
import { confirmDialog, toast } from "@openrin/ui";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import type { DbMigratorStatusResponse } from "../server/types.ts";
import { dbMigratorApi } from "./api.ts";

export function useDbMigrator() {
  const { t } = useAdminI18n();

  const loading = ref(true);
  const refreshing = ref(false);
  const submitting = ref(false);
  const status = ref<DbMigratorStatusResponse | null>(null);
  const sourceBinding = ref("");
  const targetBinding = ref("");
  const overwriteTarget = ref(false);

  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let unmounted = false;

  const bindings = computed(() => status.value?.bindings ?? []);
  const job = computed(() => status.value?.job ?? null);
  const hasTwoBindings = computed(() => bindings.value.length >= 2);
  const isRunning = computed(() => job.value?.status === "running");

  const sourceOptions = computed(() =>
    bindings.value.map((b) => ({
      value: b.bindingName,
      label: `${b.bindingName} (${t("adminDbMigrator.bindingMeta", { tables: b.tableCount, rows: b.totalRows })})`,
    })),
  );

  const targetOptions = computed(() =>
    bindings.value
      .filter((b) => b.bindingName !== sourceBinding.value)
      .map((b) => ({
        value: b.bindingName,
        label: `${b.bindingName} (${t("adminDbMigrator.bindingMeta", { tables: b.tableCount, rows: b.totalRows })})`,
      })),
  );

  const selectedTargetSummary = computed(
    () => bindings.value.find((b) => b.bindingName === targetBinding.value) ?? null,
  );

  async function loadStatus(options?: { light?: boolean }) {
    if (refreshing.value) return;
    refreshing.value = true;
    try {
      const res = await dbMigratorApi.getStatus({ light: options?.light });
      if (options?.light && status.value) {
        const prevByName = new Map(status.value.bindings.map((b) => [b.bindingName, b]));
        const mergedBindings = res.bindings.map((b) =>
          b.tableCount >= 0 ? b : (prevByName.get(b.bindingName) ?? b),
        );
        status.value = { ...res, bindings: mergedBindings };
      } else {
        status.value = res;
      }
      if (
        res.bindings.length > 0 &&
        !res.bindings.some((b) => b.bindingName === sourceBinding.value)
      ) {
        sourceBinding.value = res.bindings[0]!.bindingName;
      }
      if (
        res.bindings.length >= 2 &&
        (!targetBinding.value ||
          targetBinding.value === sourceBinding.value ||
          !res.bindings.some((b) => b.bindingName === targetBinding.value))
      ) {
        targetBinding.value =
          res.bindings.find((b) => b.bindingName !== sourceBinding.value)?.bindingName ?? "";
      }
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
    } finally {
      refreshing.value = false;
      loading.value = false;
    }
  }

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function scheduleNextPoll() {
    stopPolling();
    if (unmounted || !isRunning.value) return;
    pollTimer = setTimeout(async () => {
      await loadStatus({ light: true });
      scheduleNextPoll();
    }, 2000);
  }

  watch(isRunning, (running, prevRunning) => {
    stopPolling();
    if (running) scheduleNextPoll();
    else if (prevRunning) void loadStatus();
  });

  watch(sourceBinding, () => {
    if (targetBinding.value === sourceBinding.value) {
      targetBinding.value =
        bindings.value.find((b) => b.bindingName !== sourceBinding.value)?.bindingName ?? "";
    }
  });

  async function startMigrationConfirmed() {
    submitting.value = true;
    try {
      const res = await dbMigratorApi.start({
        sourceBinding: sourceBinding.value,
        targetBinding: targetBinding.value,
        overwriteTarget: overwriteTarget.value,
      });
      if (status.value) status.value = { ...status.value, job: res.job };
      toast.success(t("adminDbMigrator.startedToast"));
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
    } finally {
      submitting.value = false;
    }
  }

  async function handleStartClick() {
    const tgt = selectedTargetSummary.value;
    if (tgt && (tgt.tableCount > 0 || tgt.totalRows > 0)) {
      const ok = await confirmDialog({
        title: t("adminDbMigrator.confirmOverwriteTitle"),
        description: t("adminDbMigrator.confirmOverwriteDesc", {
          source: sourceBinding.value,
          target: targetBinding.value,
          rows: tgt.totalRows,
        }),
        confirmLabel: t("adminDbMigrator.confirmOverwriteAction"),
        cancelLabel: t("common.cancel"),
        tone: "danger",
      });
      if (!ok) return;
      overwriteTarget.value = true;
    }
    await startMigrationConfirmed();
  }

  async function handleCancel() {
    submitting.value = true;
    try {
      await dbMigratorApi.cancel();
      toast.info(t("adminDbMigrator.cancelledToast"));
      await loadStatus();
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
    } finally {
      submitting.value = false;
    }
  }

  async function handleClear() {
    submitting.value = true;
    try {
      await dbMigratorApi.clearJob();
      if (status.value) status.value = { ...status.value, job: null };
      toast.success(t("adminDbMigrator.clearedToast"));
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
    } finally {
      submitting.value = false;
    }
  }

  onMounted(() => void loadStatus());
  onUnmounted(() => {
    unmounted = true;
    stopPolling();
  });

  return {
    t,
    loading,
    refreshing,
    submitting,
    status,
    sourceBinding,
    targetBinding,
    overwriteTarget,
    bindings,
    job,
    hasTwoBindings,
    isRunning,
    sourceOptions,
    targetOptions,
    loadStatus,
    handleStartClick,
    handleCancel,
    handleClear,
  };
}
