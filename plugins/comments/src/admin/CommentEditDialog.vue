<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinColumn, RinDialog, RinRow } from "@openrin/ui";

defineProps<{
  open: boolean;
  saving: boolean;
}>();

const content = defineModel<string>("content", { default: "" });

const emit = defineEmits<{
  close: [];
  save: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinDialog
    :open="open"
    :title="t('adminComments.editTitle')"
    size="md"
    @update:open="(val) => { if (!val) emit('close'); }"
  >
    <RinColumn :gap="3">
      <label for="admin-comment-edit-content" class="rin-text" data-size="xs" data-weight="medium">
        {{ t("adminComments.contentLabel") }}
      </label>
      <textarea
        id="admin-comment-edit-content"
        v-model="content"
        rows="5"
        class="admin-comment-edit-textarea"
        :aria-label="t('adminComments.contentLabel')"
        :placeholder="t('adminComments.contentPlaceholder')"
      />
      <RinRow :gap="2" justify="end">
        <RinButton variant="ghost" size="sm" :disabled="saving" @click="emit('close')">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton
          variant="primary"
          size="sm"
          :disabled="saving || !content.trim()"
          @click="emit('save')"
        >
          {{ saving ? t("common.saving") : t("common.save") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>

<style scoped lang="less">
.admin-comment-edit-textarea {
  width: 100%;
  padding: 0.65rem 0.75rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
  color: var(--rin-text);
  font-family: inherit;
  font-size: 0.875rem;
  line-height: 1.5;
  resize: vertical;
  transition:
    border-color var(--rin-motion-fast),
    box-shadow var(--rin-motion-fast);

  &:focus,
  &:focus-visible {
    outline: none;
    border-color: var(--rin-accent);
    box-shadow: 0 0 0 3px
      var(--rin-focus-ring, color-mix(in srgb, var(--rin-accent) 16%, transparent));
  }
}
</style>
