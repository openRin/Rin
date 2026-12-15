<script setup lang="ts">
import { X } from "lucide-vue-next";
import { onBeforeUnmount, useId, watch } from "vue";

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

const titleId = useId();
const descId = useId();

function close() {
  emit("update:open", false);
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && props.open) {
    event.stopPropagation();
    close();
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (typeof window === "undefined") return;
    if (isOpen) {
      window.addEventListener("keydown", handleKeydown);
    } else {
      window.removeEventListener("keydown", handleKeydown);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", handleKeydown);
  }
});
</script>

<template>
  <Teleport to="body">
    <template v-if="props.open">
      <div
        class="rin-dialog-overlay"
        :data-top-layer="props.topLayer ? 'true' : undefined"
        @click="close"
      />
      <div
        role="dialog"
        aria-modal="true"
        :aria-labelledby="titleId"
        :aria-describedby="props.description ? descId : undefined"
        class="rin-dialog-content"
        :data-size="props.size"
        :data-top-layer="props.topLayer ? 'true' : undefined"
      >
        <div class="rin-dialog-header">
          <div class="rin-dialog-heading">
            <h2 :id="titleId" class="rin-dialog-title">{{ props.title }}</h2>
            <p v-if="props.description" :id="descId" class="rin-dialog-desc">
              {{ props.description }}
            </p>
          </div>
          <button type="button" class="rin-dialog-close" aria-label="Close" @click="close">
            <X :size="16" />
          </button>
        </div>
        <div class="rin-dialog-body">
          <slot />
        </div>
      </div>
    </template>
  </Teleport>
</template>
