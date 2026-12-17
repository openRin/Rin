<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { SchemaFieldList } from "@openrin/admin-ui";
import type { PluginConfigField } from "@openrin/plugin-kernel/schema";
import { RinButton, RinColumn, RinDialog, RinRow } from "@openrin/ui";

const props = defineProps<{
  open: boolean;
  editingRowId: string | null;
  manifestLabel: string;
  formFields: PluginConfigField[];
  formDraft: Record<string, unknown>;
  saving: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  save: [];
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="
      props.editingRowId
        ? t('adminResource.editTitle', { label: props.manifestLabel })
        : t('adminResource.createTitle', { label: props.manifestLabel })
    "
    size="md"
    @update:open="emit('update:open', $event)"
  >
    <RinColumn :gap="3">
      <SchemaFieldList :fields="props.formFields" :draft="props.formDraft" id-prefix="res" />
      <RinRow justify="end" :gap="2">
        <RinButton variant="secondary" @click="emit('update:open', false)">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton variant="primary" :loading="props.saving" @click="emit('save')">
          {{ t("common.save") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
