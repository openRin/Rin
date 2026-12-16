<script setup lang="ts">
import { RinColumn, RinEmptyState } from "@openrin/ui";

const props = withDefaults(
  defineProps<{
    loading: boolean;
    hasLoaded: boolean;
    empty: boolean;
    loadingText: string;
    emptyTitle: string;
    emptyDescription?: string;
    gap?: 2 | 3 | 4;
  }>(),
  {
    emptyDescription: undefined,
    gap: 3,
  },
);
</script>

<template>
  <div v-if="props.loading && !props.hasLoaded" class="admin-loading">
    {{ props.loadingText }}
  </div>
  <RinEmptyState
    v-else-if="props.empty"
    :title="props.emptyTitle"
    :description="props.emptyDescription"
  >
    <template v-if="$slots.emptyAction" #action>
      <slot name="emptyAction" />
    </template>
  </RinEmptyState>
  <RinColumn v-else :gap="props.gap" :class="{ 'admin-list-refreshing': props.loading }">
    <TransitionGroup name="admin-list">
      <slot />
    </TransitionGroup>
  </RinColumn>
</template>
