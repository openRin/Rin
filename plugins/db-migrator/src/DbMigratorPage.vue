<script setup lang="ts">
import { AdminSectionCard, AdminSkeleton } from "@openrin/admin-sdk";
import {
  RinBadge,
  RinButton,
  RinCallout,
  RinCheckbox,
  RinCode,
  RinColumn,
  RinGrid,
  RinRow,
  RinSelect,
} from "@openrin/ui";
import { Database, Play, RefreshCw } from "lucide-vue-next";
import DbMigratorProgressCard from "./DbMigratorProgressCard.vue";
import { useDbMigrator } from "./use-db-migrator.ts";

const {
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
} = useDbMigrator();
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
        <template #icon><Database :size="16" /></template>
        <template #badges>
          <RinBadge :tone="hasTwoBindings ? 'success' : 'warning'">
            {{ t("adminDbMigrator.detectedDbs", { count: bindings.length }) }}
          </RinBadge>
          <RinBadge :tone="status.queueBound ? 'success' : 'danger'">
            {{ status.queueBound ? t("adminDbMigrator.queueReady") : t("adminDbMigrator.queueMissing") }}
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
                {{ b.isPrimary ? t("adminDbMigrator.primaryBadge") : t("adminDbMigrator.secondaryBadge") }}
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
