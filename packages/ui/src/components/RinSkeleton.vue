<script setup lang="ts">
withDefaults(
  defineProps<{
    width?: string;
    height?: string;
    radius?: "sm" | "md" | "lg" | "full";
    circle?: boolean;
  }>(),
  {
    width: "100%",
    height: "1rem",
    radius: "sm",
    circle: false,
  },
);
</script>

<template>
  <span
    class="rin-skeleton"
    aria-hidden="true"
    :data-radius="circle ? 'full' : radius"
    :style="{ width, height }"
  />
</template>
