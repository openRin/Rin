<script setup lang="ts">
import { type PluginConfigField, SECRET_MASK_SENTINEL } from "@openrin/plugin-kernel/schema";
import { RinCheckbox, RinColumn, RinInput, RinSelect, RinTextarea } from "@openrin/ui";
import { ChevronDown } from "lucide-vue-next";
import { computed, reactive, ref } from "vue";
import { useAdminI18n } from "../lib/i18n.ts";

export type LeafSchemaField = Exclude<PluginConfigField, { type: "group" }>;
type LocalizedI18n = Readonly<
  Record<
    string,
    { readonly label?: string; readonly description?: string; readonly placeholder?: string }
  >
>;
type ExtendedOption = {
  readonly label: string;
  readonly value: string;
  readonly i18n?: Readonly<Record<string, string>>;
};
type ExtendedField = PluginConfigField & {
  readonly section?: string;
  readonly collapsible?: boolean;
  readonly defaultCollapsed?: boolean;
  readonly i18n?: LocalizedI18n;
  readonly options?: readonly ExtendedOption[];
};

const props = withDefaults(
  defineProps<{
    fields: readonly PluginConfigField[];
    draft: Record<string, unknown>;
    idPrefix?: string;
    secretPlaceholder?: string;
    nested?: boolean;
  }>(),
  {
    idPrefix: "field",
    nested: false,
  },
);

const { t, locale } = useAdminI18n();
const openGroups = reactive<Record<string, boolean>>({});
const advancedOpen = ref(false);

const primaryFields = computed(() =>
  props.nested
    ? props.fields
    : props.fields.filter((f) => (f as ExtendedField).section !== "advanced"),
);
const advancedFields = computed(() =>
  props.nested ? [] : props.fields.filter((f) => (f as ExtendedField).section === "advanced"),
);

function isGroupOpen(field: Extract<PluginConfigField, { type: "group" }>): boolean {
  const ext = field as ExtendedField;
  if (!ext.collapsible) return true;
  if (openGroups[field.key] === undefined) {
    openGroups[field.key] = !ext.defaultCollapsed;
  }
  return Boolean(openGroups[field.key]);
}

function toggleGroup(field: Extract<PluginConfigField, { type: "group" }>) {
  openGroups[field.key] = !isGroupOpen(field);
}

function fieldLabel(field: PluginConfigField): string {
  return (field as ExtendedField).i18n?.[locale.value]?.label ?? field.label;
}

function fieldDesc(field: PluginConfigField): string | undefined {
  return (field as ExtendedField).i18n?.[locale.value]?.description ?? field.description;
}

function fieldPlaceholder(field: LeafSchemaField): string | undefined {
  return (field as ExtendedField).i18n?.[locale.value]?.placeholder ?? field.placeholder;
}

function selectOptions(field: Extract<LeafSchemaField, { type: "select" }>) {
  const opts = (field as ExtendedField).options ?? field.options;
  return opts.map((o) => ({
    value: o.value,
    label: (o as ExtendedOption).i18n?.[locale.value] ?? o.label,
  }));
}
</script>

<template>
  <template v-for="field in primaryFields" :key="field.key">
    <div v-if="field.type === 'group'" class="schema-group">
      <button
        v-if="(field as ExtendedField).collapsible"
        type="button"
        class="schema-group-toggle"
        :aria-expanded="isGroupOpen(field) ? 'true' : 'false'"
        @click="toggleGroup(field)"
      >
        <span class="rin-text" data-size="sm" data-weight="medium">{{ fieldLabel(field) }}</span>
        <ChevronDown
          :size="15"
          class="schema-group-chevron"
          :data-open="isGroupOpen(field) ? 'true' : undefined"
        />
      </button>
      <span v-else class="rin-text" data-size="sm" data-weight="semibold">
        {{ fieldLabel(field) }}
      </span>
      <span v-if="fieldDesc(field) && isGroupOpen(field)" class="rin-text" data-size="xs" data-tone="muted">
        {{ fieldDesc(field) }}
      </span>
      <RinColumn v-if="isGroupOpen(field)" :gap="3" class="schema-group-body">
        <SchemaFieldList
          :fields="field.fields"
          :draft="props.draft"
          :id-prefix="props.idPrefix"
          :secret-placeholder="props.secretPlaceholder"
        />
      </RinColumn>
    </div>

    <RinCheckbox
      v-else-if="field.type === 'boolean'"
      :model-value="Boolean(props.draft[field.key])"
      :label="fieldLabel(field)"
      @update:model-value="props.draft[field.key] = $event"
    />

    <RinSelect
      v-else-if="field.type === 'select'"
      :id="`${props.idPrefix}-${field.key}`"
      :model-value="String(props.draft[field.key] ?? '')"
      :label="fieldLabel(field)"
      :options="selectOptions(field)"
      @update:model-value="props.draft[field.key] = $event"
    />

    <RinTextarea
      v-else-if="field.type === 'textarea'"
      :id="`${props.idPrefix}-${field.key}`"
      :model-value="String(props.draft[field.key] ?? '')"
      :label="fieldLabel(field)"
      :rows="field.rows ?? 4"
      :placeholder="fieldPlaceholder(field)"
      @update:model-value="props.draft[field.key] = $event"
    />

    <RinColumn v-else :gap="1">
      <RinInput
        :id="`${props.idPrefix}-${field.key}`"
        :model-value="String(props.draft[field.key] ?? '')"
        :label="fieldLabel(field)"
        :type="field.type === 'secret' ? 'password' : field.type === 'number' ? 'number' : 'text'"
        :placeholder="
          field.type === 'secret' && props.draft[field.key] === SECRET_MASK_SENTINEL && props.secretPlaceholder
            ? props.secretPlaceholder
            : fieldPlaceholder(field)
        "
        @update:model-value="props.draft[field.key] = $event"
      />
      <span v-if="fieldDesc(field)" class="rin-text" data-size="xs" data-tone="muted">
        {{ fieldDesc(field) }}
      </span>
    </RinColumn>
  </template>

  <div v-if="advancedFields.length > 0" class="schema-group">
    <button
      type="button"
      class="schema-group-toggle"
      :aria-expanded="advancedOpen ? 'true' : 'false'"
      @click="advancedOpen = !advancedOpen"
    >
      <span class="rin-text" data-size="sm" data-weight="medium">
        {{ t("adminResource.advancedOptions") }}
      </span>
      <ChevronDown
        :size="15"
        class="schema-group-chevron"
        :data-open="advancedOpen ? 'true' : undefined"
      />
    </button>
    <RinColumn v-if="advancedOpen" :gap="3" class="schema-group-body">
      <SchemaFieldList
        :fields="advancedFields"
        :draft="props.draft"
        :id-prefix="props.idPrefix"
        :secret-placeholder="props.secretPlaceholder"
        nested
      />
    </RinColumn>
  </div>
</template>

<style scoped lang="less">
.schema-group {
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  padding: 0.75rem 0.875rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface-muted);
}

.schema-group-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  background: transparent;
  border: 0;
  padding: 0;
  cursor: pointer;
  color: inherit;
  text-align: left;
}

.schema-group-chevron {
  transition: transform 0.15s ease;
  color: var(--rin-text-muted);
}

.schema-group-chevron[data-open="true"] {
  transform: rotate(180deg);
}

.schema-group-body {
  padding-top: 0.25rem;
}
</style>
