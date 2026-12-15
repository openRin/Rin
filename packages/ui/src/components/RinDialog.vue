<script setup lang="ts">
import { X } from "lucide-vue-next";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from "reka-ui";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    description?: string;
    size?: "sm" | "md" | "lg";
    topLayer?: boolean;
  }>(),
  {
    size: "md",
    topLayer: false,
  },
);

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();
</script>

<template>
  <DialogRoot :open="props.open" @update:open="emit('update:open', $event)">
    <DialogPortal>
      <DialogOverlay
        class="rin-dialog-overlay"
        :data-top-layer="props.topLayer ? 'true' : undefined"
      />
      <DialogContent
        class="rin-dialog-content"
        :data-size="props.size"
        :data-top-layer="props.topLayer ? 'true' : undefined"
      >
        <div class="rin-dialog-header">
          <div class="rin-dialog-heading">
            <DialogTitle class="rin-dialog-title">{{ props.title }}</DialogTitle>
            <DialogDescription v-if="props.description" class="rin-dialog-desc">
              {{ props.description }}
            </DialogDescription>
          </div>
          <DialogClose as-child>
            <button type="button" class="rin-dialog-close" aria-label="Close">
              <X :size="16" />
            </button>
          </DialogClose>
        </div>
        <div class="rin-dialog-body">
          <slot />
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
