<script setup lang="ts">
export interface RinEmptyStateProps {
  title: string;
  description?: string;
}

const props = defineProps<RinEmptyStateProps>();
</script>

<template>
  <div class="rin-empty-state">
    <h3 class="rin-empty-title">{{ props.title }}</h3>
    <p v-if="props.description" class="rin-empty-desc">
      {{ props.description }}
    </p>
    <div v-if="$slots.action" class="rin-empty-action">
      <slot name="action" />
    </div>
  </div>
</template>
