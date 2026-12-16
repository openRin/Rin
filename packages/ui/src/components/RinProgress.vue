<script setup lang="ts">
import { computed } from "vue";
import RinColumn from "./RinColumn.vue";
import RinRow from "./RinRow.vue";
import RinSpinner from "./RinSpinner.vue";

export type RinProgressTone = "accent" | "success" | "warning" | "danger";

const props = withDefaults(
  defineProps<{
    value?: number;
    indeterminate?: boolean;
    label?: string;
    hint?: string;
    spinning?: boolean;
    tone?: RinProgressTone;
  }>(),
  {
    value: 0,
    indeterminate: false,
    label: undefined,
    hint: undefined,
    spinning: false,
    tone: "accent",
  },
);

const clampedValue = computed(() => {
  if (!Number.isFinite(props.value)) return 0;
  return Math.min(100, Math.max(0, Math.round(props.value)));
});
</script>

<template>
  <RinColumn :gap="2">
    <RinRow
      v-if="props.label || $slots.label || props.spinning || $slots.actions"
      align="center"
      justify="between"
      :gap="2"
      wrap
    >
      <RinRow align="center" :gap="2">
        <RinSpinner v-if="props.spinning" size="sm" />
        <slot name="label">
          <span v-if="props.label" class="rin-text" data-size="xs" data-weight="medium">
            {{ props.label }}
          </span>
        </slot>
      </RinRow>
      <RinRow v-if="$slots.actions" align="center" :gap="2">
        <slot name="actions" />
      </RinRow>
    </RinRow>

    <div
      class="rin-progress-track"
      role="progressbar"
      :aria-valuenow="props.indeterminate ? undefined : clampedValue"
      aria-valuemin="0"
      aria-valuemax="100"
    >
      <div
        class="rin-progress-bar"
        :data-tone="props.tone"
        :data-indeterminate="props.indeterminate ? 'true' : undefined"
        :style="props.indeterminate ? undefined : { width: `${clampedValue}%` }"
      />
    </div>

    <p v-if="props.hint" class="rin-text" data-size="xs" data-tone="muted">
      {{ props.hint }}
    </p>
  </RinColumn>
</template>
