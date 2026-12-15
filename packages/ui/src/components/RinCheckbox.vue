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
    @click="toggle"
    class="inline-flex items-center gap-2 text-xs text-[var(--rin-text)] select-none cursor-pointer disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rin-accent)] rounded-[var(--rin-radius-sm)]"
  >
    <span
      :class="[
        'w-4 h-4 shrink-0 rounded-[4px] border flex items-center justify-center transition-colors',
        props.modelValue
          ? 'bg-[var(--rin-accent)] border-[var(--rin-accent)] text-[var(--rin-accent-foreground)]'
          : 'bg-[var(--rin-surface)] border-[var(--rin-border)] hover:border-[var(--rin-text-muted)]',
      ]"
    >
      <Check v-if="props.modelValue" class="w-3 h-3 stroke-[3]" />
    </span>
    <span v-if="props.label || $slots.default" class="leading-5">
      <slot>{{ props.label }}</slot>
    </span>
  </button>
</template>
