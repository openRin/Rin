<script setup lang="ts">
import { type PluginConfigField, SECRET_MASK_SENTINEL } from "@openrin/plugin-kernel/schema";
import { RinCheckbox, RinColumn, RinInput, RinSelect, RinTextarea } from "@openrin/ui";

export type LeafSchemaField = Exclude<PluginConfigField, { type: "group" }>;

const props = withDefaults(
  defineProps<{
    fields: readonly LeafSchemaField[];
    draft: Record<string, unknown>;
    idPrefix?: string;
    secretPlaceholder?: string;
  }>(),
  {
    idPrefix: "field",
  },
);
</script>

<template>
  <template v-for="field in props.fields" :key="field.key">
    <RinCheckbox
      v-if="field.type === 'boolean'"
      :model-value="Boolean(props.draft[field.key])"
      :label="field.label"
      @update:model-value="props.draft[field.key] = $event"
    />

    <RinSelect
      v-else-if="field.type === 'select'"
      :id="`${props.idPrefix}-${field.key}`"
      :model-value="String(props.draft[field.key] ?? '')"
      :label="field.label"
      :options="field.options.map((o) => ({ value: o.value, label: o.label }))"
      @update:model-value="props.draft[field.key] = $event"
    />

    <RinTextarea
      v-else-if="field.type === 'textarea'"
      :id="`${props.idPrefix}-${field.key}`"
      :model-value="String(props.draft[field.key] ?? '')"
      :label="field.label"
      :rows="field.rows ?? 4"
      :placeholder="field.placeholder"
      @update:model-value="props.draft[field.key] = $event"
    />

    <RinColumn v-else :gap="1">
      <RinInput
        :id="`${props.idPrefix}-${field.key}`"
        :model-value="String(props.draft[field.key] ?? '')"
        :label="field.label"
        :type="field.type === 'secret' ? 'password' : field.type === 'number' ? 'number' : 'text'"
        :placeholder="
          field.type === 'secret' && props.draft[field.key] === SECRET_MASK_SENTINEL && props.secretPlaceholder
            ? props.secretPlaceholder
            : field.placeholder
        "
        @update:model-value="props.draft[field.key] = $event"
      />
      <span v-if="field.description" class="rin-text" data-size="xs" data-tone="muted">
        {{ field.description }}
      </span>
    </RinColumn>
  </template>
</template>
