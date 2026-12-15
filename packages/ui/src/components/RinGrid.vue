<script setup lang="ts">
export interface RinGridProps {
  as?: string;
  cols?: 1 | 2 | 3 | 4 | "auto";
  gap?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8;
}

const props = withDefaults(defineProps<RinGridProps>(), {
  as: "div",
  cols: 2,
  gap: 4,
});
</script>

<template>
  <component
    :is="props.as"
    class="rin-grid"
    :data-cols="String(props.cols)"
    :data-gap="String(props.gap)"
  >
    <slot />
  </component>
</template>
