<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import { RinBadge, RinButton, RinCallout, RinProgress, type RinProgressTone } from "@openrin/ui";
import { Square, Trash2 } from "lucide-vue-next";
import { computed } from "vue";
import type { DbMigrationJobDTO } from "../server/types.ts";
import DbMigratorTableList from "./DbMigratorTableList.vue";

const props = defineProps<{
  job: DbMigrationJobDTO;
  submitting: boolean;
}>();

const emit = defineEmits<{
  cancel: [];
  clear: [];
}>();

const { t } = useAdminI18n();

const isRunning = computed(() => props.job.status === "running");

const progressPercent = computed(() => {
  if (props.job.status === "completed" || props.job.status === "completed_with_warnings") {
    return 100;
  }
  if (props.job.totalRows <= 0) {
    return props.job.phase === "verifying" ? 90 : 15;
  }
  return Math.min(99, Math.round((props.job.copiedRows / props.job.totalRows) * 100));
});

const phaseLabel = computed(() => {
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
  return map[props.job.phase] ?? props.job.phase;
});

const phaseBadgeTone = computed<"success" | "warning" | "danger" | "accent" | "muted">(() => {
  const s = props.job.status;
  if (s === "completed") return "success";
  if (s === "completed_with_warnings") return "warning";
  if (s === "failed") return "danger";
  if (s === "running") return "accent";
  return "muted";
});

const progressTone = computed<RinProgressTone>(() => {
  const s = props.job.status;
  if (s === "failed") return "danger";
  if (s === "completed") return "success";
  if (s === "completed_with_warnings") return "warning";
  return "accent";
});
</script>

<template>
  <AdminSectionCard :title="t('adminDbMigrator.progressTitle')" :gap="4">
    <template #badges>
      <RinBadge :tone="phaseBadgeTone">{{ phaseLabel }}</RinBadge>
    </template>
    <template #actions>
      <RinButton
        v-if="isRunning"
        type="button"
        variant="danger"
        size="sm"
        :disabled="submitting"
        @click="emit('cancel')"
      >
        <Square :size="13" />
        <span>{{ t("adminDbMigrator.cancelMigration") }}</span>
      </RinButton>
      <RinButton
        v-else
        type="button"
        variant="secondary"
        size="sm"
        :disabled="submitting"
        @click="emit('clear')"
      >
        <Trash2 :size="13" />
        <span>{{ t("adminDbMigrator.clearHistory") }}</span>
      </RinButton>
    </template>

    <RinProgress
      :spinning="isRunning"
      :indeterminate="isRunning && job.totalRows <= 0"
      :value="progressPercent"
      :tone="progressTone"
      :label="
        t('adminDbMigrator.rowsProgress', {
          copied: job.copiedRows,
          total: job.totalRows,
          tables: job.totalTables,
        })
      "
      :hint="`${job.sourceBinding} → ${job.targetBinding}`"
    />

    <RinCallout
      v-if="job.error"
      tone="danger"
      compact
      :title="t('adminDbMigrator.phaseFailed')"
      :description="job.error"
    />

    <DbMigratorTableList :tables="job.tables" />
  </AdminSectionCard>
</template>