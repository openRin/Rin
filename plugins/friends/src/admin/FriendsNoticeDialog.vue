<script setup lang="ts">
import "@openrin/ui/styles/prose.less";
import { useAdminI18n } from "@openrin/admin-runtime";
import { renderMarkdownEdgeSync } from "@openrin/markdown/browser";
import { RinButton, RinCard, RinColumn, RinDialog, RinRow, RinTextarea } from "@openrin/ui";
import { computed } from "vue";

const props = defineProps<{
  open: boolean;
  saving: boolean;
  modelValue: string;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  "update:modelValue": [value: string];
  submit: [];
}>();

const { t } = useAdminI18n();

const previewHtml = computed(() =>
  props.modelValue.trim() ? renderMarkdownEdgeSync(props.modelValue).renderedHtml : "",
);
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="t('adminFriends.noticeTitle')"
    size="lg"
    @update:open="emit('update:open', $event)"
  >
    <form @submit.prevent="emit('submit')">
      <RinColumn :gap="4">
        <RinTextarea
          :model-value="props.modelValue"
          :rows="7"
          :placeholder="t('adminFriends.noticePlaceholder')"
          @update:model-value="emit('update:modelValue', $event)"
        />
        <RinColumn v-if="previewHtml" :gap="2">
          <span class="rin-field-label">{{ t("adminFriends.noticePreview") }}</span>
          <RinCard variant="bordered" padding="md">
            <div class="rin-prose" style="font-size: 0.875rem;" v-html="previewHtml" />
          </RinCard>
        </RinColumn>
        <span v-else class="rin-text" data-size="xs" data-tone="muted">
          {{ t("adminFriends.noticeEmptyHint") }}
        </span>
        <RinRow :gap="2" justify="end">
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            @click="emit('update:open', false)"
          >
            {{ t("common.cancel") }}
          </RinButton>
          <RinButton type="submit" size="sm" :disabled="props.saving">
            {{ props.saving ? t("common.saving") : t("common.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>
