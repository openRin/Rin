<script setup lang="ts">
export interface RinContainerProps {
  as?: string;
  size?: "sm" | "md" | "lg" | "xl" | "full";
}

const props = withDefaults(defineProps<RinContainerProps>(), {
  as: "div",
  size: "lg",
});
</script>

<template>
  <component :is="props.as" class="rin-container" :data-size="props.size">
    <slot />
  </component>
</template>
