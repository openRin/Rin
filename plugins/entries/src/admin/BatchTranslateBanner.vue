<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { BatchTranslateJobStatus } from "@openrin/blog-core/contracts";
import { RinBadge, RinButton, RinCallout, RinProgress } from "@openrin/ui";

defineProps<{
  job: BatchTranslateJobStatus | null;
  doneCount: number;
  percent: number;
  cancelling: boolean;
}>();

const emit = defineEmits<{
  cancel: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinCallout tone="info" compact>
    <RinProgress
      spinning
      :value="percent"
      :label="
        t('adminEntries.batchTranslating', {
          done: doneCount,
          total: job?.total ?? 0,
        })
      "
      :hint="
        job?.mode === 'queue'
          ? t('adminEntries.batchTranslateQueueHint')
          : t('adminEntries.batchTranslateBrowserHint')
      "
    >
      <template #actions>
        <RinBadge :tone="job?.mode === 'queue' ? 'success' : 'muted'">
          {{
            job?.mode === "queue"
              ? t("adminEntries.batchTranslateModeQueue")
              : t("adminEntries.batchTranslateModeBrowser")
          }}
        </RinBadge>
        <RinButton
          type="button"
          variant="secondary"
          size="sm"
          :disabled="cancelling"
          @click="emit('cancel')"
        >
          {{ t("common.cancel") }}
        </RinButton>
      </template>
    </RinProgress>
  </RinCallout>
</template>
