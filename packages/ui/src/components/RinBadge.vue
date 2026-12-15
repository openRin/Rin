<script setup lang="ts">
export interface RinBadgeProps {
  tone?: "default" | "accent" | "muted" | "success" | "warning" | "danger";
}

const props = withDefaults(defineProps<RinBadgeProps>(), {
  tone: "default",
});
</script>

<template>
  <span class="rin-badge" :data-tone="props.tone">
    <slot />
  </span>
</template>
