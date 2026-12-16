<script setup lang="ts">
import { coreApi, useAdminI18n } from "@openrin/admin-sdk";
import { type PluginRuntimeInfoDTO, resolveLocalizedMetadata } from "@openrin/contracts";
import { type PluginConfigField, SECRET_MASK_SENTINEL } from "@openrin/plugin-kernel/schema";
import {
  RinButton,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinInput,
  RinRow,
  RinSelect,
  RinTextarea,
  toast,
} from "@openrin/ui";
import { computed, ref, watch } from "vue";

const open = defineModel<boolean>("open", { default: false });

const props = defineProps<{
  plugin: PluginRuntimeInfoDTO | null;
}>();

const emit = defineEmits<{
  saved: [];
}>();

const { t, locale } = useAdminI18n();
const saving = ref(false);
const draft = ref<Record<string, unknown>>({});

type LeafField = Exclude<PluginConfigField, { type: "group" }>;

const schemaFields = computed<LeafField[]>(() => {
  if (!props.plugin || !Array.isArray(props.plugin.configSchema)) return [];
  const raw = props.plugin.configSchema as PluginConfigField[];
  const flat: LeafField[] = [];
  for (const field of raw) {
    if (field.type === "group") {
      for (const child of field.fields) {
        if (child.type !== "group") flat.push(child);
      }
    } else {
      flat.push(field);
    }
  }
  return flat;
});

function initDraft(plugin: PluginRuntimeInfoDTO | null) {
  if (!plugin) {
    draft.value = {};
    return;
  }
  const next: Record<string, unknown> = {};
  for (const field of schemaFields.value) {
    const raw = plugin.config?.[field.key] ?? field.defaultValue;
    if (field.type === "stringArray" || field.type === "multiselect") {
      next[field.key] = Array.isArray(raw) ? raw.join(", ") : "";
    } else if (field.type === "boolean") {
      next[field.key] = Boolean(raw);
    } else if (field.type === "number") {
      next[field.key] = raw !== undefined && raw !== null ? String(raw) : "";
    } else {
      next[field.key] = raw !== undefined && raw !== null ? String(raw) : "";
    }
  }
  draft.value = next;
}

watch(
  () => [open.value, props.plugin] as const,
  ([isOpen, plugin]) => {
    if (isOpen) {
      initDraft(plugin);
    }
  },
  { immediate: true },
);

async function handleSave() {
  if (!props.plugin) return;
  const payload: Record<string, unknown> = {};

  for (const field of schemaFields.value) {
    const val = draft.value[field.key];
    if (field.type === "boolean") {
      payload[field.key] = Boolean(val);
    } else if (field.type === "number") {
      const str = String(val ?? "").trim();
      if (str === "") {
        if (field.defaultValue !== undefined) payload[field.key] = field.defaultValue;
      } else {
        const num = Number(str);
        if (Number.isNaN(num)) {
          toast.error(`${field.label}: ${t("adminModules.invalidNumber")}`);
          return;
        }
        payload[field.key] = num;
      }
    } else if (field.type === "stringArray" || field.type === "multiselect") {
      const str = String(val ?? "");
      payload[field.key] = str
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
    } else {
      payload[field.key] = String(val ?? "");
    }
  }

  saving.value = true;
  try {
    await coreApi.updatePluginConfig(props.plugin.id, payload);
    toast.success(t("adminModules.configSaved"));
    open.value = false;
    emit("saved");
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t("adminModules.configSaveError"));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <RinDialog
    v-model:open="open"
    :title="plugin ? `${resolveLocalizedMetadata(plugin, locale).name} · ${t('adminModules.configure')}` : t('adminModules.configure')"
    size="md"
  >
    <RinColumn :gap="4">
      <p v-if="schemaFields.length === 0" class="plugin-dialog-empty">
        {{ t("adminModules.noConfigSchema") }}
      </p>

      <template v-for="field in schemaFields" :key="field.key">
        <RinCheckbox
          v-if="field.type === 'boolean'"
          :model-value="Boolean(draft[field.key])"
          :label="field.label"
          @update:model-value="draft[field.key] = $event"
        />

        <RinSelect
          v-else-if="field.type === 'select'"
          :id="`cfg-${field.key}`"
          :model-value="String(draft[field.key] ?? '')"
          :label="field.label"
          :options="field.options.map((o) => ({ value: o.value, label: o.label }))"
          @update:model-value="draft[field.key] = $event"
        />

        <RinTextarea
          v-else-if="field.type === 'textarea'"
          :id="`cfg-${field.key}`"
          :model-value="String(draft[field.key] ?? '')"
          :label="field.label"
          :rows="field.rows ?? 4"
          :placeholder="field.placeholder"
          @update:model-value="draft[field.key] = $event"
        />

        <RinColumn v-else :gap="1">
          <RinInput
            :id="`cfg-${field.key}`"
            :model-value="String(draft[field.key] ?? '')"
            :label="field.label"
            :type="field.type === 'secret' ? 'password' : 'text'"
            :placeholder="
              field.type === 'secret' && draft[field.key] === SECRET_MASK_SENTINEL
                ? t('adminModules.secretMaskHint')
                : field.placeholder
            "
            @update:model-value="draft[field.key] = $event"
          />
          <span v-if="field.description" class="rin-text" data-size="xs" data-tone="muted">
            {{ field.description }}
          </span>
        </RinColumn>
      </template>

      <RinRow justify="end" :gap="2" class="plugin-dialog-actions">
        <RinButton variant="secondary" @click="open = false">
          {{ t("common.cancel") }}
        </RinButton>
        <RinButton
          variant="primary"
          :loading="saving"
          :disabled="schemaFields.length === 0"
          @click="handleSave"
        >
          {{ t("common.save") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>

<style scoped lang="less">
.plugin-dialog-empty {
  margin: 0;
  font-size: 0.875rem;
  color: var(--rin-text-muted);
}

.plugin-dialog-actions {
  padding-top: var(--rin-space-2);
  border-top: 1px solid var(--rin-border);
}
</style>
