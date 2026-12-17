<script setup lang="ts">
import RinSpinner from "./RinSpinner.vue";

export interface RinButtonProps {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  as?: "button" | "a";
  type?: "button" | "submit" | "reset";
  href?: string;
  disabled?: boolean;
  loading?: boolean;
}

const props = withDefaults(defineProps<RinButtonProps>(), {
  variant: "primary",
  size: "md",
  as: "button",
  type: "button",
  disabled: false,
  loading: false,
});
</script>

<template>
  <component
    :is="props.as"
    :type="props.as === 'button' ? props.type : undefined"
    :href="props.as === 'a' ? props.href : undefined"
    :disabled="props.as === 'button' ? props.disabled || props.loading : undefined"
    :aria-disabled="props.disabled || props.loading ? 'true' : undefined"
    :aria-busy="props.loading ? 'true' : undefined"
    class="rin-button"
    :data-variant="props.variant"
    :data-size="props.size"
  >
    <RinSpinner v-if="props.loading" size="sm" />
    <slot />
  </component>
</template>
