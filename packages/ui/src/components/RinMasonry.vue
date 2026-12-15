<script setup lang="ts">
export interface RinMasonryProps {
  as?: string;
  cols?: 1 | 2 | 3;
}

const props = withDefaults(defineProps<RinMasonryProps>(), {
  as: "div",
  cols: 2,
});
</script>

<template>
  <component :is="props.as" class="rin-masonry" :data-cols="String(props.cols)">
    <slot />
  </component>
</template>
