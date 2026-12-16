<script setup lang="ts">
import { ref } from "vue";

export interface RinSegmentedOption {
  value: string;
  label: string;
  count?: number;
  disabled?: boolean;
}

const props = withDefaults(
  defineProps<{
    modelValue: string;
    options: readonly RinSegmentedOption[];
    ariaLabel?: string;
    role?: "tablist" | "group";
  }>(),
  {
    ariaLabel: undefined,
    role: "tablist",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const containerRef = ref<HTMLElement | null>(null);

function selectOption(option: RinSegmentedOption) {
  if (option.disabled || option.value === props.modelValue) return;
  emit("update:modelValue", option.value);
}

function handleKeydown(event: KeyboardEvent, index: number) {
  if (
    event.key !== "ArrowRight" &&
    event.key !== "ArrowLeft" &&
    event.key !== "Home" &&
    event.key !== "End"
  ) {
    return;
  }

  const enabledIndices = props.options
    .map((opt, idx) => (opt.disabled ? -1 : idx))
    .filter((idx) => idx >= 0);
  if (enabledIndices.length === 0) return;

  let nextIdx = index;
  if (event.key === "Home") {
    nextIdx = enabledIndices[0]!;
  } else if (event.key === "End") {
    nextIdx = enabledIndices[enabledIndices.length - 1]!;
  } else {
    const pos = enabledIndices.indexOf(index);
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextPos = (pos + delta + enabledIndices.length) % enabledIndices.length;
    nextIdx = enabledIndices[nextPos]!;
  }

  event.preventDefault();
  const targetOption = props.options[nextIdx];
  if (!targetOption) return;
  selectOption(targetOption);
  const buttons = containerRef.value?.querySelectorAll<HTMLButtonElement>(
    "button.rin-segmented-btn",
  );
  buttons?.[nextIdx]?.focus();
}
</script>

<template>
  <div ref="containerRef" class="rin-segmented" :role="props.role" :aria-label="props.ariaLabel">
    <button
      v-for="(option, index) in props.options"
      :key="option.value"
      type="button"
      class="rin-segmented-btn"
      :role="props.role === 'tablist' ? 'tab' : undefined"
      :aria-selected="props.role === 'tablist' ? props.modelValue === option.value : undefined"
      :aria-pressed="props.role === 'group' ? props.modelValue === option.value : undefined"
      :data-active="props.modelValue === option.value ? 'true' : undefined"
      :disabled="option.disabled"
      @click="selectOption(option)"
      @keydown="handleKeydown($event, index)"
    >
      <span>{{ option.label }}</span>
      <span v-if="option.count !== undefined" class="rin-segmented-count">
        {{ option.count }}
      </span>
    </button>
  </div>
</template>
