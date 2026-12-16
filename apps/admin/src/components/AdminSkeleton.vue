<script setup lang="ts">
import { RinCard, RinColumn, RinGrid, RinRow, RinSkeleton, RinSpinner } from "@openrin/ui";
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    variant?: "list" | "grid" | "dashboard" | "form" | "editor" | "inline";
    rows?: number;
    cols?: 1 | 2 | 3 | 4;
    embedded?: boolean;
    label?: string;
  }>(),
  {
    variant: "list",
    rows: 4,
    cols: 2,
    embedded: false,
    label: undefined,
  },
);

const gridCount = computed(() => (props.cols === 3 ? 6 : 4));
</script>

<template>
  <div v-if="variant === 'inline'" class="admin-loading">
    <RinSpinner size="md" :label="label" />
  </div>

  <RinColumn v-else-if="variant === 'dashboard'" :gap="6">
    <RinGrid :cols="4" :gap="4">
      <RinCard v-for="i in 4" :key="i" variant="elevated" padding="md">
        <RinColumn :gap="2">
          <RinSkeleton width="45%" height="0.75rem" />
          <RinSkeleton width="35%" height="1.75rem" />
        </RinColumn>
      </RinCard>
    </RinGrid>

    <RinCard variant="elevated" padding="md">
      <RinColumn :gap="4">
        <RinRow :gap="2" align="center" justify="between">
          <RinSkeleton width="8rem" height="1rem" />
          <RinSkeleton width="10rem" height="1.75rem" radius="md" />
        </RinRow>
        <RinSkeleton width="100%" height="14rem" radius="md" />
      </RinColumn>
    </RinCard>

    <RinGrid :cols="2" :gap="4">
      <RinCard v-for="i in 2" :key="i" variant="elevated" padding="md">
        <RinColumn :gap="3">
          <RinSkeleton width="35%" height="0.75rem" />
          <RinSkeleton width="60%" height="1.25rem" />
          <RinSkeleton width="80%" height="0.875rem" />
        </RinColumn>
      </RinCard>
    </RinGrid>
  </RinColumn>

  <RinColumn v-else-if="variant === 'form'" :gap="6">
    <RinCard v-for="section in 2" :key="section" variant="elevated" padding="md">
      <RinColumn :gap="4">
        <RinSkeleton width="28%" height="1rem" />
        <RinColumn v-for="field in 3" :key="field" :gap="2">
          <RinSkeleton width="20%" height="0.75rem" />
          <RinSkeleton width="100%" height="2.375rem" radius="md" />
        </RinColumn>
      </RinColumn>
    </RinCard>
  </RinColumn>

  <RinColumn v-else-if="variant === 'editor'" :gap="4">
    <RinRow :gap="3" align="center" justify="between">
      <RinSkeleton width="10rem" height="2rem" radius="md" />
      <RinRow :gap="2">
        <RinSkeleton width="5.5rem" height="2rem" radius="md" />
        <RinSkeleton width="5.5rem" height="2rem" radius="md" />
      </RinRow>
    </RinRow>
    <RinSkeleton width="100%" height="2.75rem" radius="md" />
    <RinSkeleton width="100%" height="28rem" radius="lg" />
  </RinColumn>

  <RinGrid v-else-if="variant === 'grid'" :cols="cols" :gap="4">
    <RinCard v-for="i in gridCount" :key="i" variant="elevated" padding="sm">
      <RinColumn :gap="3">
        <RinSkeleton v-if="cols === 3" width="100%" height="9rem" radius="md" />
        <RinSkeleton width="65%" height="1rem" />
        <RinRow :gap="2">
          <RinSkeleton width="4rem" height="1.25rem" radius="full" />
          <RinSkeleton width="4.5rem" height="1.25rem" radius="full" />
        </RinRow>
      </RinColumn>
    </RinCard>
  </RinGrid>

  <div v-else-if="embedded" class="admin-divider-list">
    <div v-for="i in rows" :key="i" class="admin-list-row" style="padding: 1rem 1.25rem;">
      <RinColumn :gap="2" style="flex: 1 1 0%; min-width: 0;">
        <RinRow :gap="2" align="center">
          <RinSkeleton width="42%" height="1rem" />
          <RinSkeleton width="3.5rem" height="1.25rem" radius="full" />
        </RinRow>
        <RinSkeleton width="64%" height="0.75rem" />
      </RinColumn>
      <RinSkeleton width="1.75rem" height="1.75rem" circle />
    </div>
  </div>

  <RinCard v-else variant="elevated" padding="none">
    <div class="admin-divider-list">
      <div v-for="i in rows" :key="i" class="admin-list-row" style="padding: 1rem 1.25rem;">
        <RinColumn :gap="2" style="flex: 1 1 0%; min-width: 0;">
          <RinRow :gap="2" align="center">
            <RinSkeleton width="42%" height="1rem" />
            <RinSkeleton width="3.5rem" height="1.25rem" radius="full" />
          </RinRow>
          <RinSkeleton width="64%" height="0.75rem" />
        </RinColumn>
        <RinSkeleton width="1.75rem" height="1.75rem" circle />
      </div>
    </div>
  </RinCard>
</template>
