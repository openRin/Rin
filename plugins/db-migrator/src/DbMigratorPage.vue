<script setup lang="ts">
import { ApiClientError, useAdminI18n } from "@openrin/admin-sdk";
import {
  RinBadge,
  RinButton,
  RinCallout,
  RinCard,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinProgress,
  RinRow,
  RinSelect,
  RinSkeleton,
  toast,
} from "@openrin/ui";
import { ArrowRight, Database, Play, RefreshCw, Square, Trash2 } from "lucide-vue-next";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { dbMigratorApi } from "./api.ts";
import DbMigratorTableList from "./DbMigratorTableList.vue";
import type { DbMigratorStatusResponse } from "./types.ts";

const { t } = useAdminI18n();

const loading = ref(true);
const refreshing = ref(false);
const submitting = ref(false);
const status = ref<DbMigratorStatusResponse | null>(null);
const sourceBinding = ref("");
const targetBinding = ref("");
const overwriteTarget = ref(false);
const confirmOverwriteOpen = ref(false);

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

const progressPercent = computed(() => {
  if (!job.value) return 0;
  if (job.value.status === "completed" || job.value.status === "completed_with_warnings") {
    return 100;
  }
  if (job.value.totalRows <= 0) {
    return job.value.phase === "verifying" ? 90 : 15;
  }
  return Math.min(99, Math.round((job.value.copiedRows / job.value.totalRows) * 100));
});

const phaseLabel = computed(() => {
  const phase = job.value?.phase ?? "idle";
  const map: Record<string, string> = {
    idle: t("adminDbMigrator.phaseIdle"),
    preparing: t("adminDbMigrator.phasePreparing"),
    copying: t("adminDbMigrator.phaseCopying"),
    verifying: t("adminDbMigrator.phaseVerifying"),
    completed: t("adminDbMigrator.phaseCompleted"),
    completed_with_warnings: t("adminDbMigrator.phaseCompletedWarnings"),
    failed: t("adminDbMigrator.phaseFailed"),
    cancelled: t("adminDbMigrator.phaseCancelled"),
  };
  return map[phase] ?? phase;
});

const phaseBadgeVariant = computed(() => {
  const s = job.value?.status;
  if (s === "completed") return "success";
  if (s === "completed_with_warnings") return "warning";
  if (s === "failed") return "danger";
  if (s === "running") return "accent";
  return "neutral";
});

async function loadStatus(options?: { light?: boolean }) {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    const res = await dbMigratorApi.getStatus({ light: options?.light });
    if (options?.light && status.value) {
      const prevByName = new Map(status.value.bindings.map((b) => [b.bindingName, b]));
      const mergedBindings = res.bindings.map((b) => {
        if (b.tableCount >= 0) return b;
        return prevByName.get(b.bindingName) ?? b;
      });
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
  if (running) {
    scheduleNextPoll();
  } else if (prevRunning) {
    void loadStatus();
  }
});

watch(sourceBinding, () => {
  if (targetBinding.value === sourceBinding.value) {
    targetBinding.value =
      bindings.value.find((b) => b.bindingName !== sourceBinding.value)?.bindingName ?? "";
  }
});

async function startMigrationConfirmed() {
  confirmOverwriteOpen.value = false;
  submitting.value = true;
  try {
    const res = await dbMigratorApi.start({
      sourceBinding: sourceBinding.value,
      targetBinding: targetBinding.value,
      overwriteTarget: overwriteTarget.value,
    });
    if (status.value) {
      status.value = { ...status.value, job: res.job };
    }
    toast.success(t("adminDbMigrator.startedToast"));
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  } finally {
    submitting.value = false;
  }
}

function handleStartClick() {
  const tgt = selectedTargetSummary.value;
  if (tgt && (tgt.tableCount > 0 || tgt.totalRows > 0)) {
    overwriteTarget.value = true;
    confirmOverwriteOpen.value = true;
    return;
  }
  void startMigrationConfirmed();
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
    if (status.value) {
      status.value = { ...status.value, job: null };
    }
    toast.success(t("adminDbMigrator.clearedToast"));
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("common.error"));
  } finally {
    submitting.value = false;
  }
}

onMounted(() => {
  void loadStatus();
});

onUnmounted(() => {
  unmounted = true;
  stopPolling();
});
</script>

<template>
  <RinColumn :gap="5">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinColumn :gap="1">
        <RinRow :gap="2" align="center">
          <Database :size="18" />
          <h2 class="dbm-title">{{ t("adminDbMigrator.title") }}</h2>
        </RinRow>
        <p class="dbm-subtitle">{{ t("adminDbMigrator.subtitle") }}</p>
      </RinColumn>
      <RinButton
        variant="secondary"
        size="sm"
        :disabled="loading || refreshing"
        :loading="refreshing && !loading"
        @click="loadStatus()"
      >
        <RefreshCw v-if="!(refreshing && !loading)" :size="14" />
        <span>{{ t("common.refresh") }}</span>
      </RinButton>
    </RinRow>

    <RinSkeleton v-if="loading" height="180px" />

    <template v-else-if="status">
      <RinCard variant="elevated" padding="md">
        <RinColumn :gap="4">
          <RinRow :gap="2" align="center" justify="between" wrap>
            <h3 class="dbm-section-title">{{ t("adminDbMigrator.bindingsTitle") }}</h3>
            <RinRow :gap="2" wrap>
              <RinBadge :variant="hasTwoBindings ? 'success' : 'warning'" size="sm">
                {{ t("adminDbMigrator.detectedDbs", { count: bindings.length }) }}
              </RinBadge>
              <RinBadge :variant="status.queueBound ? 'success' : 'danger'" size="sm">
                {{
                  status.queueBound
                    ? t("adminDbMigrator.queueReady")
                    : t("adminDbMigrator.queueMissing")
                }}
              </RinBadge>
            </RinRow>
          </RinRow>

          <RinRow :gap="2" wrap>
            <RinBadge
              v-for="b in bindings"
              :key="b.bindingName"
              :variant="b.isPrimary ? 'accent' : 'neutral'"
              size="sm"
            >
              {{ b.bindingName }} ·
              {{ b.isPrimary ? t("adminDbMigrator.primaryBadge") : t("adminDbMigrator.secondaryBadge") }}
              ({{ t("adminDbMigrator.bindingMeta", { tables: b.tableCount, rows: b.totalRows }) }})
            </RinBadge>
          </RinRow>

          <RinCallout
            v-if="!hasTwoBindings"
            tone="warning"
            :title="t('adminDbMigrator.needTwoTitle')"
          >
            {{ t("adminDbMigrator.needTwoDesc") }}
          </RinCallout>

          <template v-else>
            <RinRow :gap="4" align="end" wrap>
              <RinColumn :gap="1" class="dbm-select-col">
                <label class="rin-field-label">{{ t("adminDbMigrator.sourceLabel") }}</label>
                <RinSelect
                  :model-value="sourceBinding"
                  :options="sourceOptions"
                  :disabled="isRunning || submitting"
                  @update:model-value="sourceBinding = String($event)"
                />
              </RinColumn>

              <ArrowRight :size="18" class="dbm-arrow" />

              <RinColumn :gap="1" class="dbm-select-col">
                <label class="rin-field-label">{{ t("adminDbMigrator.targetLabel") }}</label>
                <RinSelect
                  :model-value="targetBinding"
                  :options="targetOptions"
                  :disabled="isRunning || submitting"
                  @update:model-value="targetBinding = String($event)"
                />
              </RinColumn>
            </RinRow>

            <RinRow :gap="4" align="center" justify="between" wrap>
              <RinCheckbox
                id="dbm-overwrite"
                v-model="overwriteTarget"
                :label="t('adminDbMigrator.overwriteLabel')"
                :disabled="isRunning || submitting"
              />
              <RinButton
                variant="primary"
                :disabled="!status.queueBound || isRunning || submitting || !targetBinding"
                @click="handleStartClick"
              >
                <Play :size="14" />
                <span>{{ t("adminDbMigrator.startMigration") }}</span>
              </RinButton>
            </RinRow>
          </template>
        </RinColumn>
      </RinCard>

      <RinCard v-if="job" variant="elevated" padding="md">
        <RinColumn :gap="4">
          <RinRow :gap="3" align="center" justify="between" wrap>
            <RinRow :gap="2" align="center">
              <h3 class="dbm-section-title">{{ t("adminDbMigrator.progressTitle") }}</h3>
              <RinBadge :variant="phaseBadgeVariant" size="sm">{{ phaseLabel }}</RinBadge>
            </RinRow>
            <RinRow :gap="2">
              <RinButton
                v-if="isRunning"
                variant="danger"
                size="sm"
                :disabled="submitting"
                @click="handleCancel"
              >
                <Square :size="13" />
                <span>{{ t("adminDbMigrator.cancelMigration") }}</span>
              </RinButton>
              <RinButton
                v-else
                variant="ghost"
                size="sm"
                :disabled="submitting"
                @click="handleClear"
              >
                <Trash2 :size="13" />
                <span>{{ t("adminDbMigrator.clearHistory") }}</span>
              </RinButton>
            </RinRow>
          </RinRow>

          <RinColumn :gap="2">
            <RinRow :gap="2" justify="between" align="center">
              <span class="dbm-meta-text">
                {{ job.sourceBinding }} → {{ job.targetBinding }}
              </span>
              <span class="dbm-meta-text">
                {{
                  t("adminDbMigrator.rowsProgress", {
                    copied: job.copiedRows,
                    total: job.totalRows,
                    tables: job.totalTables,
                  })
                }}
              </span>
            </RinRow>
            <RinProgress
              :value="progressPercent"
              :tone="
                job.status === 'failed'
                  ? 'danger'
                  : job.status === 'completed'
                    ? 'success'
                    : 'accent'
              "
            />
          </RinColumn>

          <RinCallout v-if="job.error" tone="danger" :title="t('adminDbMigrator.phaseFailed')">
            {{ job.error }}
          </RinCallout>

          <DbMigratorTableList :tables="job.tables" />
        </RinColumn>
      </RinCard>

      <RinCallout
        :tone="job?.status === 'completed' ? 'success' : 'info'"
        :title="t('adminDbMigrator.cutoverTitle')"
      >
        {{ t("adminDbMigrator.cutoverDesc") }}
      </RinCallout>
    </template>

    <RinDialog
      :open="confirmOverwriteOpen"
      :title="t('adminDbMigrator.confirmOverwriteTitle')"
      @update:open="confirmOverwriteOpen = $event"
    >
      <RinColumn :gap="4">
        <p class="dbm-dialog-text">
          {{
            t("adminDbMigrator.confirmOverwriteDesc", {
              source: sourceBinding,
              target: targetBinding,
              rows: selectedTargetSummary?.totalRows ?? 0,
            })
          }}
        </p>
        <RinRow :gap="2" justify="end">
          <RinButton variant="secondary" @click="confirmOverwriteOpen = false">
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton variant="danger" :disabled="submitting" @click="startMigrationConfirmed">
            {{ t("adminDbMigrator.confirmOverwriteAction") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </RinDialog>
  </RinColumn>
</template>

<style scoped lang="less">
@import "@openrin/ui/styles/tokens.less";

.dbm-title {
  margin: 0;
  font-size: var(--rin-text-lg);
  font-weight: 600;
}

.dbm-subtitle {
  margin: 0;
  font-size: var(--rin-text-sm);
  color: var(--rin-text-muted);
}

.dbm-section-title {
  margin: 0;
  font-size: var(--rin-text-base);
  font-weight: 600;
}

.dbm-select-col {
  flex: 1 1 240px;
}

.dbm-arrow {
  margin-bottom: 10px;
  color: var(--rin-text-muted);
}

.dbm-meta-text {
  font-size: var(--rin-text-xs);
  color: var(--rin-text-muted);
}

.dbm-dialog-text {
  margin: 0;
  font-size: var(--rin-text-sm);
  line-height: 1.5;
}
</style>
