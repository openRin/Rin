<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinColumn, RinDialog, RinProgress, RinRow } from "@openrin/ui";
import { Sparkles, X } from "lucide-vue-next";

const props = defineProps<{
  open: boolean;
  checking: boolean;
  running: boolean;
  schemaReady: boolean;
  totalMissing: number;
  doneCount: number;
  updatedCount: number;
  failedCount: number;
  finished: boolean;
  progressPct: number;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  start: [];
  cancel: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="t('adminMedia.blurhashDialogTitle')"
    size="sm"
    @update:open="emit('update:open', $event)"
  >
    <RinColumn :gap="4">
      <p class="rin-text" data-size="sm" data-tone="muted">
        {{ t("adminMedia.blurhashDialogDesc") }}
      </p>

      <div v-if="!props.schemaReady" class="rin-text" data-size="sm" data-tone="muted">
        {{ t("adminMedia.blurhashMigrationPending") }}
      </div>

      <div v-else-if="props.checking && !props.running" class="rin-text" data-size="sm" data-tone="muted">
        {{ t("adminMedia.blurhashChecking") }}
      </div>

      <RinColumn v-else-if="props.running" :gap="2">
        <RinProgress
          spinning
          :value="props.progressPct"
          :label="t('adminMedia.blurhashProgress', { done: props.doneCount, total: props.totalMissing })"
        />
        <span class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminMedia.blurhashStats", { updated: props.updatedCount, failed: props.failedCount }) }}
        </span>
      </RinColumn>

      <div v-else-if="props.totalMissing === 0" class="rin-text" data-size="sm">
        {{ t("adminMedia.blurhashNone") }}
      </div>

      <div v-else class="rin-text" data-size="sm">
        {{ t("adminMedia.blurhashMissingCount", { count: props.totalMissing }) }}
      </div>

      <RinRow :gap="2" align="center" justify="end">
        <RinButton
          v-if="props.running"
          type="button"
          variant="secondary"
          size="sm"
          @click="emit('cancel')"
        >
          <X :size="14" />
          <span>{{ t("common.cancel") }}</span>
        </RinButton>
        <template v-else>
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            @click="emit('update:open', false)"
          >
            {{ t("adminMedia.blurhashClose") }}
          </RinButton>
          <RinButton
            v-if="props.schemaReady && props.totalMissing > 0 && !props.checking"
            type="button"
            size="sm"
            @click="emit('start')"
          >
            <Sparkles :size="14" />
            <span>{{ t("adminMedia.blurhashStart") }}</span>
          </RinButton>
        </template>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
