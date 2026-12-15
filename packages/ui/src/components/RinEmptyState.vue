<script setup lang="ts">
export interface RinEmptyStateProps {
  title: string;
  description?: string;
}

const props = defineProps<RinEmptyStateProps>();
</script>

<template>
  <div
    class="flex flex-col items-center justify-center rounded-[var(--rin-radius-lg)] border border-dashed border-[var(--rin-border)] px-6 py-12 text-center"
  >
    <h3 class="text-sm font-medium text-[var(--rin-text)]">{{ props.title }}</h3>
    <p v-if="props.description" class="mt-1.5 max-w-md text-xs text-[var(--rin-text-muted)]">
      {{ props.description }}
    </p>
    <div v-if="$slots.action" class="mt-4">
      <slot name="action" />
    </div>
  </div>
</template>
