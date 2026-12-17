<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { PluginConfigField } from "@openrin/plugin-kernel/server";
import {
  RinButton,
  RinCheckbox,
  RinColumn,
  RinInput,
  RinRow,
  RinSelect,
  RinTextarea,
} from "@openrin/ui";
import { Plus, X } from "lucide-vue-next";

const props = defineProps<{
  schema: readonly PluginConfigField[];
  config: Record<string, unknown>;
  setSecrets: readonly string[];
  newRecipientDraft: Record<string, string>;
  localizeField: (field: PluginConfigField) => { label: string; placeholder: string };
  getArrayValue: (key: string) => string[];
  addRecipient: (key: string) => void;
  removeRecipient: (key: string, value: string) => void;
}>();

const { t } = useAdminI18n();
</script>

<template>
  <RinColumn :gap="3">
    <template v-for="field in props.schema" :key="field.key">
      <RinInput
        v-if="field.type === 'string' || field.type === 'url'"
        :id="`notif-cfg-${field.key}`"
        :model-value="String(props.config[field.key] ?? '')"
        :label="props.localizeField(field).label"
        :placeholder="props.localizeField(field).placeholder"
        :required="field.required"
        @update:model-value="props.config[field.key] = $event"
      />
      <RinInput
        v-else-if="field.type === 'secret'"
        :id="`notif-cfg-${field.key}`"
        type="password"
        :model-value="String(props.config[field.key] ?? '')"
        :label="props.localizeField(field).label"
        :placeholder="
          props.setSecrets.includes(field.key)
            ? t('adminNotifications.secretKeepPlaceholder')
            : props.localizeField(field).placeholder
        "
        @update:model-value="props.config[field.key] = $event"
      />
      <RinTextarea
        v-else-if="field.type === 'textarea'"
        :id="`notif-cfg-${field.key}`"
        :rows="3"
        :model-value="String(props.config[field.key] ?? '')"
        :label="props.localizeField(field).label"
        :placeholder="props.localizeField(field).placeholder"
        @update:model-value="props.config[field.key] = $event"
      />
      <RinCheckbox
        v-else-if="field.type === 'boolean'"
        :id="`notif-cfg-${field.key}`"
        :model-value="Boolean(props.config[field.key])"
        :label="props.localizeField(field).label"
        @update:model-value="props.config[field.key] = $event"
      />
      <RinSelect
        v-else-if="field.type === 'select' && field.options"
        :id="`notif-cfg-${field.key}`"
        :model-value="String(props.config[field.key] ?? field.options[0]?.value ?? '')"
        :label="props.localizeField(field).label"
        :options="field.options.map((o) => ({ value: o.value, label: o.label }))"
        @update:model-value="props.config[field.key] = $event"
      />
      <RinColumn v-else-if="field.type === 'stringArray'" :gap="2">
        <RinRow :gap="2" align="end">
          <div style="flex: 1 1 0; min-width: 0;">
            <RinInput
              :id="`notif-cfg-${field.key}`"
              :model-value="props.newRecipientDraft[field.key] ?? ''"
              :label="props.localizeField(field).label"
              :placeholder="props.localizeField(field).placeholder"
              @update:model-value="props.newRecipientDraft[field.key] = $event"
              @keydown.enter.prevent="props.addRecipient(field.key)"
            />
          </div>
          <RinButton type="button" variant="secondary" size="sm" @click="props.addRecipient(field.key)">
            <Plus :size="14" />
            <span>{{ t("common.add") }}</span>
          </RinButton>
        </RinRow>
        <div v-if="props.getArrayValue(field.key).length > 0" class="notifications-recipients-list">
          <span v-for="item in props.getArrayValue(field.key)" :key="item" class="notifications-recipient-tag">
            <span>{{ item }}</span>
            <button
              type="button"
              class="notifications-recipient-remove"
              :aria-label="t('common.delete')"
              @click="props.removeRecipient(field.key, item)"
            >
              <X :size="12" />
            </button>
          </span>
        </div>
      </RinColumn>
    </template>
  </RinColumn>
</template>
