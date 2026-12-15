<script setup lang="ts">
export interface RinColumnProps {
  as?: string;
  gap?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8;
  align?: "start" | "center" | "end" | "stretch" | "baseline";
  justify?: "start" | "center" | "end" | "between";
}

const props = withDefaults(defineProps<RinColumnProps>(), {
  as: "div",
  gap: 3,
});
</script>

<template>
  <component
    :is="props.as"
    class="rin-column"
    :data-gap="String(props.gap)"
    :data-align="props.align"
    :data-justify="props.justify"
  >
    <slot />
  </component>
</template>
