<script setup lang="ts">
import { AdminSectionCard, AdminSkeleton, ApiClientError, useAdminI18n } from "@openrin/admin-sdk";
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCallout,
  RinCheckbox,
  RinCode,
  RinColumn,
  RinGrid,
  RinRow,
  RinSelect,
  toast,
} from "@openrin/ui";
import { Database, Play, RefreshCw } from "lucide-vue-next";
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { dbMigratorApi } from "./api.ts";
import DbMigratorProgressCard from "./DbMigratorProgressCard.vue";
import type { DbMigratorStatusResponse } from "./types.ts";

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
  <div>
    <AdminSkeleton v-if="loading" variant="form" />
    <RinColumn v-else-if="status" :gap="6">
      <AdminSectionCard
        :title="t('adminDbMigrator.bindingsTitle')"
        :description="t('adminDbMigrator.subtitle')"
        :gap="4"
      >
        <template #icon>
          <Database :size="16" />
        </template>
        <template #badges>
          <RinBadge :tone="hasTwoBindings ? 'success' : 'warning'">
            {{ t("adminDbMigrator.detectedDbs", { count: bindings.length }) }}
          </RinBadge>
          <RinBadge :tone="status.queueBound ? 'success' : 'danger'">
            {{
              status.queueBound
                ? t("adminDbMigrator.queueReady")
                : t("adminDbMigrator.queueMissing")
            }}
          </RinBadge>
        </template>
        <template #actions>
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="loading || refreshing"
            :loading="refreshing && !loading"
            @click="loadStatus()"
          >
            <RefreshCw v-if="!(refreshing && !loading)" :size="14" />
            <span>{{ t("common.refresh") }}</span>
          </RinButton>
        </template>

        <div class="admin-divider-list dbm-binding-list">
          <div v-for="b in bindings" :key="b.bindingName" class="admin-list-row dbm-binding-row">
            <RinRow align="center" :gap="2" wrap>
              <RinCode :code="b.bindingName" variant="chip" />
              <RinBadge :tone="b.isPrimary ? 'accent' : 'muted'">
                {{
                  b.isPrimary ? t("adminDbMigrator.primaryBadge") : t("adminDbMigrator.secondaryBadge")
                }}
              </RinBadge>
            </RinRow>
            <span class="rin-text dbm-num" data-size="xs" data-tone="muted">
              {{ t("adminDbMigrator.bindingMeta", { tables: b.tableCount, rows: b.totalRows }) }}
            </span>
          </div>
        </div>

        <RinCallout
          v-if="!hasTwoBindings"
          tone="warning"
          compact
          :title="t('adminDbMigrator.needTwoTitle')"
          :description="t('adminDbMigrator.needTwoDesc')"
        >
          <RinCode
            code="bun x wrangler d1 create rin-apac --location apac"
            variant="row"
            copyable
            :copy-label="t('common.copy')"
            :copied-label="t('common.copied')"
          />
        </RinCallout>

        <template v-else>
          <RinGrid :cols="2" :gap="3">
            <RinSelect
              :label="t('adminDbMigrator.sourceLabel')"
              :model-value="sourceBinding"
              :options="sourceOptions"
              :disabled="isRunning || submitting"
              @update:model-value="sourceBinding = String($event)"
            />
            <RinSelect
              :label="t('adminDbMigrator.targetLabel')"
              :model-value="targetBinding"
              :options="targetOptions"
              :disabled="isRunning || submitting"
              @update:model-value="targetBinding = String($event)"
            />
          </RinGrid>

          <RinRow :gap="3" align="center" justify="between" wrap>
            <RinCheckbox
              id="dbm-overwrite"
              v-model="overwriteTarget"
              :label="t('adminDbMigrator.overwriteLabel')"
              :disabled="isRunning || submitting"
            />
            <RinButton
              type="button"
              variant="primary"
              size="sm"
              :disabled="!status.queueBound || isRunning || submitting || !targetBinding"
              :loading="submitting"
              @click="handleStartClick"
            >
              <Play v-if="!submitting" :size="14" />
              <span>{{ t("adminDbMigrator.startMigration") }}</span>
            </RinButton>
          </RinRow>
        </template>
      </AdminSectionCard>

      <DbMigratorProgressCard
        v-if="job"
        :job="job"
        :submitting="submitting"
        @cancel="handleCancel"
        @clear="handleClear"
      />

      <RinCallout
        :tone="job?.status === 'completed' ? 'success' : 'neutral'"
        compact
        :title="t('adminDbMigrator.cutoverTitle')"
        :description="t('adminDbMigrator.cutoverDesc')"
      />
    </RinColumn>
  </div>
</template>

<style scoped lang="less">
@import "@openrin/ui/styles/tokens.less";

.dbm-binding-list {
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-surface-muted);
  padding-inline: 0.75rem;
}

.dbm-binding-row {
  padding-block: 0.625rem;
}

.dbm-num {
  font-variant-numeric: tabular-nums;
}
</style>