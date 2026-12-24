<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinColumn, RinInput, RinRow } from "@openrin/ui";
import { computed } from "vue";
import {
  datetimeLocalToIso,
  isFutureIsoTimestamp,
  isoToDatetimeLocal,
} from "./entry-editor-helpers.ts";

const publishedAt = defineModel<string | null>({ default: null });

const { t } = useAdminI18n();

const localValue = computed(() => isoToDatetimeLocal(publishedAt.value));
const isFuture = computed(() => isFutureIsoTimestamp(publishedAt.value));

function handleInput(val: string) {
  publishedAt.value = datetimeLocalToIso(val);
}
</script>

<template>
  <RinColumn :gap="1">
    <RinRow align="center" justify="between">
      <label for="e-published-at" class="rin-field-label">
        {{ t("adminEditor.publishedAt") }}
      </label>
      <RinButton
        v-if="publishedAt"
        type="button"
        variant="ghost"
        size="sm"
        @click="publishedAt = null"
      >
        {{ t("adminEditor.clearPublishedAt") }}
      </RinButton>
    </RinRow>
    <RinInput
      id="e-published-at"
      type="datetime-local"
      :model-value="localValue"
      @update:model-value="handleInput"
    />
    <p
      class="rin-text entry-publish-time-hint"
      :class="{ 'entry-publish-time-future': isFuture }"
      data-size="xs"
      data-tone="muted"
    >
      {{ isFuture ? t("adminEditor.publishedAtFutureHint") : t("adminEditor.publishedAtHint") }}
    </p>
  </RinColumn>
</template>

<style lang="less" scoped>
.entry-publish-time-hint {
  margin: 0;
  line-height: 1.5;
}

.entry-publish-time-future {
  color: color-mix(in srgb, var(--rin-warning) 72%, var(--rin-text));
}
</style>
