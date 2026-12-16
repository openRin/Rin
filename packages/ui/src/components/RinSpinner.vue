<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: "sm" | "md" | "lg";
    label?: string;
  }>(),
  {
    size: "md",
    label: undefined,
  },
);
</script>

<template>
  <span class="rin-spinner-wrap" role="status" :aria-label="label || 'Loading'">
    <span class="rin-spinner" :data-size="size" aria-hidden="true" />
    <span v-if="label" class="rin-text" data-size="xs" data-tone="muted">{{ label }}</span>
  </span>
</template>
