<script setup lang="ts">
import { computed } from "vue";

export interface RinCardProps {
  variant?: "bordered" | "elevated" | "flat";
  padding?: "none" | "sm" | "md" | "lg";
}

const props = withDefaults(defineProps<RinCardProps>(), {
  variant: "bordered",
  padding: "md",
});

const variantClass = computed(() => {
  switch (props.variant) {
    case "elevated":
      return "bg-[var(--rin-surface)] border border-[var(--rin-border)] shadow-sm";
    case "flat":
      return "bg-[var(--rin-surface-muted)] border border-transparent";
    case "bordered":
      return "bg-[var(--rin-surface)] border border-[var(--rin-border)]";
  }
});

const paddingClass = computed(() => {
  switch (props.padding) {
    case "none":
      return "p-0";
    case "sm":
      return "p-4";
    case "md":
      return "p-6";
    case "lg":
      return "p-8";
  }
});
</script>

<template>
  <div :class="['rounded-[var(--rin-radius-lg)]', variantClass, paddingClass]">
    <slot />
  </div>
</template>
