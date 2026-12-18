<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { AdminSectionCard } from "@openrin/admin-ui";
import type { MirrorStatusDTO } from "@openrin/blog-core/contracts";
import { RinBadge, RinButton, RinCode, RinProgress, RinRow } from "@openrin/ui";
import { computed } from "vue";

const props = defineProps<{
  status: MirrorStatusDTO | null;
  syncing?: boolean;
}>();

const emit = defineEmits<{
  sync: [];
}>();

const { t } = useAdminI18n();

const job = computed(() => props.status?.job ?? null);
const total = computed(() => job.value?.total ?? 0);
const completed = computed(() => job.value?.completed ?? 0);
const percent = computed(() =>
  total.value > 0 ? Math.min(100, Math.round((completed.value / total.value) * 100)) : 0,
);
</script>

<template>
  <AdminSectionCard
    v-if="props.status?.bound && props.status.initialized"
    :title="t('adminSettings.mirrorSection')"
    :description="t('adminSettings.mirrorSectionDesc')"
    :gap="3"
  >
    <template #badges>
      <RinBadge tone="success">
        {{
          t("adminSettings.r2Bound", {
            name: props.status.bindingName ?? "SITE_BUCKET",
          })
        }}
      </RinBadge>
      <RinBadge tone="success">
        {{ t("adminSettings.mirrorSyncedPages", { count: props.status.pageCount }) }}
      </RinBadge>
      <RinBadge v-if="props.status?.needsRebuild && !props.syncing" tone="warning">
        {{ t("adminSettings.mirrorStaleBadge") }}
      </RinBadge>
    </template>
    <template #actions>
      <RinButton
        type="button"
        size="sm"
        :variant="props.status?.needsRebuild ? 'primary' : 'secondary'"
        :disabled="props.syncing"
        @click="emit('sync')"
      >
        {{
          props.syncing
            ? t("adminSettings.mirrorSyncing")
            : props.status?.needsRebuild
              ? t("adminSettings.mirrorRebuildNow")
              : t("adminSettings.mirrorRebuild")
        }}
      </RinButton>
    </template>

    <RinRow v-if="props.status.siteOrigin" :gap="2" align="center">
      <RinCode :code="props.status.siteOrigin" variant="chip" />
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
