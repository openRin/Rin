<script setup lang="ts">
import { computed } from "vue";

export interface RinBadgeProps {
  tone?: "default" | "accent" | "muted" | "success" | "warning";
}

const props = withDefaults(defineProps<RinBadgeProps>(), {
  tone: "default",
});

const toneClass = computed(() => {
  switch (props.tone) {
    case "accent":
      return "bg-[var(--rin-accent)] text-[var(--rin-accent-foreground)] border-transparent";
    case "muted":
      return "bg-[var(--rin-surface-muted)] text-[var(--rin-text-muted)] border-transparent";
    case "success":
      return "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20";
    case "warning":
      return "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20";
    case "default":
      return "bg-[var(--rin-surface)] text-[var(--rin-text)] border-[var(--rin-border)]";
  }
});
</script>

<template>
  <span
    :class="[
      'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium',
      toneClass,
    ]"
  >
    <slot />
  </span>
</template>
