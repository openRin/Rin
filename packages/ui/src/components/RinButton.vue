<script setup lang="ts">
import { Primitive } from "reka-ui";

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
</script>

<template>
  <Primitive
    :as="props.as"
    :type="props.as === 'button' ? props.type : undefined"
    :href="props.as === 'a' ? props.href : undefined"
    :disabled="props.as === 'button' ? props.disabled : undefined"
    :aria-disabled="props.disabled ? 'true' : undefined"
    class="rin-button"
    :data-variant="props.variant"
    :data-size="props.size"
  >
    <slot />
  </Primitive>
</template>
