<script setup lang="ts">
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "reka-ui";

const props = withDefaults(
  defineProps<{
    open?: boolean;
    align?: "start" | "center" | "end";
    sideOffset?: number;
  }>(),
  {
    open: undefined,
    align: "end",
    sideOffset: 8,
  },
);

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();
</script>

<template>
  <PopoverRoot
    v-bind="props.open !== undefined ? { open: props.open } : {}"
    @update:open="emit('update:open', $event)"
  >
    <PopoverTrigger as-child>
      <slot name="trigger" />
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        class="rin-popover-content"
        :align="props.align"
        :side-offset="props.sideOffset"
      >
        <slot />
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
