<script setup lang="ts">
import { Primitive } from "reka-ui";
import { computed } from "vue";

export interface RinButtonProps {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  as?: "button" | "a";
  type?: "button" | "submit" | "reset";
  href?: string;
  disabled?: boolean;
}

const props = withDefaults(defineProps<RinButtonProps>(), {
  variant: "primary",
  size: "md",
  as: "button",
  type: "button",
  disabled: false,
});

const variantClasses = computed(() => {
  switch (props.variant) {
    case "primary":
      return "bg-[var(--rin-accent)] text-[var(--rin-accent-foreground)] hover:opacity-90 border-transparent";
    case "secondary":
      return "bg-[var(--rin-surface)] text-[var(--rin-text)] border-[var(--rin-border)] hover:bg-[var(--rin-surface-muted)]";
    case "ghost":
      return "bg-transparent text-[var(--rin-text-muted)] border-transparent hover:bg-[var(--rin-surface-muted)] hover:text-[var(--rin-text)]";
    case "danger":
      return "bg-[var(--rin-danger)] text-white border-transparent hover:opacity-90";
  }
});

const sizeClasses = computed(() => {
  switch (props.size) {
    case "sm":
      return "h-8 px-3 text-xs";
    case "md":
      return "h-9 px-4 text-sm";
    case "lg":
      return "h-10 px-5 text-sm";
  }
});
</script>

<template>
  <Primitive
    :as="props.as"
    :type="props.as === 'button' ? props.type : undefined"
    :href="props.as === 'a' ? props.href : undefined"
    :disabled="props.as === 'button' ? props.disabled : undefined"
    :aria-disabled="props.disabled ? 'true' : undefined"
    :class="[
      'inline-flex items-center justify-center gap-2 rounded-[var(--rin-radius-md)] border font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rin-accent)] disabled:pointer-events-none disabled:opacity-50 cursor-pointer',
      variantClasses,
      sizeClasses,
    ]"
  >
    <slot />
  </Primitive>
</template>
