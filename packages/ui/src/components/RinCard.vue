<script setup lang="ts">
export interface RinCardProps {
  variant?: "bordered" | "elevated" | "flat";
  padding?: "none" | "sm" | "md" | "lg";
  interactive?: boolean;
}

const props = withDefaults(defineProps<RinCardProps>(), {
  variant: "bordered",
  padding: "md",
  interactive: false,
});
</script>

<template>
  <div
    class="rin-card"
    :data-variant="props.variant"
    :data-padding="props.padding"
    :data-interactive="props.interactive ? 'true' : undefined"
  >
    <slot />
  </div>
</template>
