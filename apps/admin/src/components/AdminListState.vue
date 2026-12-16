<script setup lang="ts">
import { RinCard, RinColumn, RinEmptyState, RinGrid } from "@openrin/ui";
import AdminSkeleton from "./AdminSkeleton.vue";

const props = withDefaults(
  defineProps<{
    loading: boolean;
    hasLoaded: boolean;
    empty: boolean;
    loadingText?: string;
    emptyTitle: string;
    emptyDescription?: string;
    gap?: 2 | 3 | 4;
    layout?: "column" | "grid" | "list-card";
    cols?: 1 | 2 | 3 | 4;
    rows?: number;
  }>(),
  {
    loadingText: undefined,
    emptyDescription: undefined,
    gap: 3,
    layout: "column",
    cols: 2,
    rows: 4,
  },
);
</script>

<template>
  <AdminSkeleton
    v-if="props.loading && !props.hasLoaded"
    :variant="props.layout === 'grid' ? 'grid' : 'list'"
    :cols="props.cols"
    :rows="props.rows"
  />
  <RinEmptyState
    v-else-if="props.empty"
    :title="props.emptyTitle"
    :description="props.emptyDescription"
  >
    <template v-if="$slots.emptyAction" #action>
      <slot name="emptyAction" />
    </template>
  </RinEmptyState>
  <RinGrid
    v-else-if="props.layout === 'grid'"
    :cols="props.cols"
    :gap="props.gap"
    :class="{ 'admin-list-refreshing': props.loading }"
  >
    <TransitionGroup name="admin-list">
      <slot />
    </TransitionGroup>
  </RinGrid>
  <RinCard
    v-else-if="props.layout === 'list-card'"
    variant="elevated"
    padding="none"
    :class="{ 'admin-list-refreshing': props.loading }"
  >
    <div class="admin-divider-list">
      <slot />
    </div>
  </RinCard>
  <RinColumn v-else :gap="props.gap" :class="{ 'admin-list-refreshing': props.loading }">
    <TransitionGroup name="admin-list">
      <slot />
    </TransitionGroup>
  </RinColumn>
</template>
