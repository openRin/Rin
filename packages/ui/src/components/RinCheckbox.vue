<script setup lang="ts">
import { Check } from "lucide-vue-next";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    label?: string;
    disabled?: boolean;
    id?: string;
  }>(),
  {
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
}>();

function toggle() {
  if (props.disabled) return;
  emit("update:modelValue", !props.modelValue);
}
</script>

<template>
  <button
    :id="props.id"
    type="button"
    role="checkbox"
    :aria-checked="props.modelValue ? 'true' : 'false'"
    :disabled="props.disabled"
    class="rin-checkbox"
    @click="toggle"
  >
    <span class="rin-checkbox-box" :data-checked="props.modelValue ? 'true' : 'false'">
      <Check v-if="props.modelValue" width="12" height="12" stroke-width="3" />
    </span>
    <span v-if="props.label || $slots.default" class="rin-checkbox-label">
      <slot>{{ props.label }}</slot>
    </span>
  </button>
</template>
