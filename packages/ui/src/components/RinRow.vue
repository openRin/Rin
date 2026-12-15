<script setup lang="ts">
export interface RinRowProps {
  as?: string;
  gap?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8;
  align?: "start" | "center" | "end" | "stretch" | "baseline";
  justify?: "start" | "center" | "end" | "between";
  wrap?: boolean;
  inline?: boolean;
}

const props = withDefaults(defineProps<RinRowProps>(), {
  as: "div",
  gap: 2,
  wrap: false,
  inline: false,
});
</script>

<template>
  <component
    :is="props.as"
    class="rin-row"
    :data-gap="String(props.gap)"
    :data-align="props.align"
    :data-justify="props.justify"
    :data-wrap="props.wrap ? 'true' : undefined"
    :data-inline="props.inline ? 'true' : undefined"
  >
    <slot />
  </component>
</template>
