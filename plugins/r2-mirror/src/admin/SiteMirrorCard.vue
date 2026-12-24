<script setup lang="ts">
import { formatIsoDateTime, useAdminI18n } from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import type { MirrorStatusDTO, MirrorSyncJobDTO } from "@openrin/blog-core/contracts";
import { RinBadge, RinButton, RinCode, RinProgress, RinRow } from "@openrin/ui";
import { computed } from "vue";

const props = defineProps<{
  status: MirrorStatusDTO | null;
  job?: MirrorSyncJobDTO | null;
  syncing?: boolean;
  compact?: boolean;
}>();

const emit = defineEmits<{
  sync: [];
}>();

const { t } = useAdminI18n();

const activeJob = computed(() => props.job ?? props.status?.job ?? null);
const lastSyncedIso = computed(() =>
  activeJob.value?.status === "completed"
    ? activeJob.value.finishedAt || activeJob.value.updatedAt || ""
    : "",
);
const lastSyncedText = computed(() =>
  lastSyncedIso.value ? formatIsoDateTime(lastSyncedIso.value, { seconds: false }) : "",
);
const lastSyncedTitle = computed(() =>
  lastSyncedIso.value ? formatIsoDateTime(lastSyncedIso.value, { seconds: true }) : "",
);
const total = computed(() => activeJob.value?.total ?? 0);
const completed = computed(() => activeJob.value?.completed ?? 0);
const percent = computed(() =>
  total.value > 0 ? Math.min(100, Math.round((completed.value / total.value) * 100)) : 0,
);
const actionLabel = computed(() =>
  props.syncing
    ? t("adminSettings.mirrorSyncing")
    : props.status?.needsRebuild
      ? t("adminSettings.mirrorRebuildNow")
      : t("adminSettings.mirrorRebuild"),
);
</script>

<template>
  <template v-if="props.status?.bound && props.status.initialized">
    <div v-if="props.compact" class="rin-mirror-compact">
      <div class="rin-mirror-compact__head">
        <div class="rin-mirror-compact__title-wrap">
          <span class="rin-mirror-compact__title">{{ t("adminSettings.mirrorSection") }}</span>
          <RinBadge variant="dot" tone="success" class="rin-mirror-compact__badge">
            {{ t("adminSettings.mirrorSyncedPages", { count: props.status.pageCount }) }}
          </RinBadge>
          <time
            v-if="lastSyncedText && !props.syncing"
            class="rin-mirror-time"
            :datetime="lastSyncedIso"
            :title="lastSyncedTitle"
          >
            {{ t("adminSettings.mirrorLastSynced", { time: lastSyncedText }) }}
          </time>
        </div>
        <RinButton
          type="button"
          size="sm"
          :variant="props.status.needsRebuild ? 'primary' : 'secondary'"
          :disabled="props.syncing"
          class="rin-mirror-compact__btn"
          @click="emit('sync')"
        >
          {{ actionLabel }}
        </RinButton>
      </div>
      <RinProgress
        v-if="props.syncing"
        spinning
        :indeterminate="total === 0"
        :value="percent"
        :label="
          total > 0
            ? t('adminSettings.mirrorProgressRunning', { completed, total, percent })
            : t('adminSettings.mirrorProgressPreparing')
        "
      />
    </div>

    <AdminSectionCard
      v-else
      :title="t('adminSettings.mirrorSection')"
      :description="t('adminSettings.mirrorSectionDesc')"
      :gap="3"
    >
      <template #badges>
        <RinBadge variant="dot" tone="success">
          {{ t("adminSettings.mirrorSyncedPages", { count: props.status.pageCount }) }}
        </RinBadge>
      </template>
      <template #actions>
        <RinButton
          type="button"
          size="sm"
          :variant="props.status.needsRebuild ? 'primary' : 'secondary'"
          :disabled="props.syncing"
          @click="emit('sync')"
        >
          {{ actionLabel }}
        </RinButton>
      </template>

      <RinRow v-if="props.status.siteOrigin || lastSyncedText" :gap="3" align="center" wrap>
        <RinCode v-if="props.status.siteOrigin" :code="props.status.siteOrigin" variant="chip" />
        <time
          v-if="lastSyncedText && !props.syncing"
          class="rin-mirror-time"
          :datetime="lastSyncedIso"
          :title="lastSyncedTitle"
        >
          {{ t("adminSettings.mirrorLastSynced", { time: lastSyncedText }) }}
        </time>
      </RinRow>

      <RinProgress
        v-if="props.syncing"
        spinning
        :indeterminate="total === 0"
        :value="percent"
        :label="
          total > 0
            ? t('adminSettings.mirrorProgressRunning', { completed, total, percent })
            : t('adminSettings.mirrorProgressPreparing')
        "
        :hint="t('adminSettings.mirrorBackgroundHint')"
      />
    </AdminSectionCard>
  </template>
</template>

<style scoped lang="less">
.rin-mirror-compact {
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
  background: var(--rin-surface);
}

.rin-mirror-compact__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.625rem;
  min-width: 0;
}

.rin-mirror-compact__title-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.25rem;
  min-width: 0;
  flex: 1 1 auto;
}

.rin-mirror-compact__title {
  font-size: 0.8125rem;
  font-weight: 600;
  line-height: 1.3;
  color: var(--rin-text);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rin-mirror-compact__badge,
.rin-mirror-compact__btn {
  flex-shrink: 0;
}

.rin-mirror-time {
  font-size: 0.75rem;
  line-height: 1.35;
  color: var(--rin-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
