<script setup lang="ts">
import { Check, Minus } from "lucide-vue-next";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    indeterminate?: boolean;
    label?: string;
    ariaLabel?: string;
    disabled?: boolean;
    id?: string;
  }>(),
  {
    indeterminate: false,
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  select: [value: boolean, event: MouseEvent];
}>();

function toggle(event: MouseEvent) {
  if (props.disabled) return;
  const next = !props.modelValue;
  emit("update:modelValue", next);
  emit("select", next, event);
}
</script>

<template>
  <button
    :id="props.id"
    type="button"
    role="checkbox"
    :aria-checked="props.indeterminate ? 'mixed' : props.modelValue ? 'true' : 'false'"
    :aria-label="props.ariaLabel || undefined"
    :disabled="props.disabled"
    class="rin-checkbox"
    @click="toggle"
  >
    <span
      class="rin-checkbox-box"
      :data-checked="props.modelValue ? 'true' : 'false'"
      :data-indeterminate="props.indeterminate ? 'true' : 'false'"
    >
      <Minus v-if="props.indeterminate" :size="11" :stroke-width="3" />
      <Check v-else-if="props.modelValue" :size="11" :stroke-width="3" />
    </span>
    <span v-if="props.label || $slots.default" class="rin-checkbox-label">
      <slot>{{ props.label }}</slot>
    </span>
  </button>
</template>
