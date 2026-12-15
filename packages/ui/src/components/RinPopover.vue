<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

const props = withDefaults(
  defineProps<{
    open?: boolean;
    align?: "start" | "center" | "end";
    sideOffset?: number;
    contentClass?: string;
  }>(),
  {
    open: undefined,
    align: "end",
    sideOffset: 8,
    contentClass: "",
  },
);

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const internalOpen = ref(false);
const isOpen = computed(() => (props.open !== undefined ? props.open : internalOpen.value));

const triggerRef = ref<HTMLElement | null>(null);
const contentRef = ref<HTMLElement | null>(null);
const coords = ref<{ top: number; left: number }>({ top: 0, left: 0 });

function setOpen(next: boolean) {
  if (props.open === undefined) {
    internalOpen.value = next;
  }
  emit("update:open", next);
}

function toggle() {
  setOpen(!isOpen.value);
}

function updatePosition() {
  if (typeof window === "undefined") return;
  const trigger = triggerRef.value;
  const content = contentRef.value;
  if (!trigger || !content) return;

  const rect = trigger.getBoundingClientRect();
  const cw = content.offsetWidth;
  const ch = content.offsetHeight;
  const pad = 8;

  let left = rect.left;
  if (props.align === "center") {
    left = rect.left + (rect.width - cw) / 2;
  } else if (props.align === "end") {
    left = rect.right - cw;
  }
  left = Math.max(pad, Math.min(left, window.innerWidth - cw - pad));

  let top = rect.bottom + props.sideOffset;
  if (top + ch > window.innerHeight - pad && rect.top - props.sideOffset - ch >= pad) {
    top = rect.top - props.sideOffset - ch;
  }
  top = Math.max(pad, Math.min(top, window.innerHeight - ch - pad));

  coords.value = { top, left };
}

function handlePointerDown(event: PointerEvent) {
  const target = event.target as Node | null;
  if (!target) return;
  if (triggerRef.value?.contains(target) || contentRef.value?.contains(target)) {
    return;
  }
  setOpen(false);
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    setOpen(false);
  }
}

watch(
  isOpen,
  async (open) => {
    if (typeof window === "undefined") return;
    if (open) {
      await nextTick();
      updatePosition();
      window.addEventListener("pointerdown", handlePointerDown);
      window.addEventListener("keydown", handleKeydown);
      window.addEventListener("resize", updatePosition);
      window.addEventListener("scroll", updatePosition, true);
    } else {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeydown);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    window.removeEventListener("pointerdown", handlePointerDown);
    window.removeEventListener("keydown", handleKeydown);
    window.removeEventListener("resize", updatePosition);
    window.removeEventListener("scroll", updatePosition, true);
  }
});
</script>

<template>
  <span ref="triggerRef" class="rin-popover-trigger" @click="toggle">
    <slot name="trigger" />
  </span>
  <Teleport to="body">
    <div
      v-if="isOpen"
      ref="contentRef"
      :class="['rin-popover-content', props.contentClass]"
      :style="{ position: 'fixed', top: `${coords.top}px`, left: `${coords.left}px` }"
    >
      <slot />
    </div>
  </Teleport>
</template>
