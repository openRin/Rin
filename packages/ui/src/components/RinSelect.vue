<script setup lang="ts">
import { Check, ChevronDown } from "lucide-vue-next";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

export interface RinSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

const props = withDefaults(
  defineProps<{
    modelValue: string;
    options: readonly RinSelectOption[];
    label?: string;
    placeholder?: string;
    size?: "sm" | "md";
    disabled?: boolean;
    id?: string;
  }>(),
  {
    size: "md",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const open = ref(false);
const activeIndex = ref(-1);
const triggerRef = ref<HTMLButtonElement | null>(null);
const menuRef = ref<HTMLDivElement | null>(null);
const menuStyle = ref<{ top: string; left: string; minWidth: string }>({
  top: "0px",
  left: "0px",
  minWidth: "140px",
});

const selectedOption = computed(() => props.options.find((opt) => opt.value === props.modelValue));

const displayLabel = computed(
  () => selectedOption.value?.label ?? props.placeholder ?? props.modelValue,
);

function updatePosition() {
  const el = triggerRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const margin = 6;
  const estimatedHeight = Math.min(props.options.length * 34 + 12, 248);
  const fitsBelow = rect.bottom + margin + estimatedHeight <= window.innerHeight - 8;
  const top = fitsBelow ? rect.bottom + margin : Math.max(8, rect.top - margin - estimatedHeight);
  const minWidth = Math.max(rect.width, 136);
  const left = Math.min(rect.left, Math.max(8, window.innerWidth - minWidth - 8));
  menuStyle.value = {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    minWidth: `${Math.round(minWidth)}px`,
  };
}

function closeMenu(restoreFocus = false) {
  open.value = false;
  activeIndex.value = -1;
  if (restoreFocus) {
    triggerRef.value?.focus();
  }
}

async function openMenu() {
  if (props.disabled || props.options.length === 0) return;
  const currentIdx = props.options.findIndex((opt) => opt.value === props.modelValue);
  activeIndex.value = Math.max(currentIdx, 0);
  open.value = true;
  await nextTick();
  updatePosition();
}

function toggleMenu() {
  if (open.value) {
    closeMenu();
  } else {
    void openMenu();
  }
}

function selectValue(opt: RinSelectOption) {
  if (opt.disabled) return;
  emit("update:modelValue", opt.value);
  closeMenu(true);
}

function moveActive(delta: number) {
  if (!props.options.length) return;
  let next = activeIndex.value;
  for (let i = 0; i < props.options.length; i += 1) {
    next = (next + delta + props.options.length) % props.options.length;
    if (!props.options[next]?.disabled) {
      activeIndex.value = next;
      return;
    }
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (props.disabled) return;
  if (!open.value) {
    if (
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      event.key === "Enter" ||
      event.key === " "
    ) {
      event.preventDefault();
      void openMenu();
    }
    return;
  }

  switch (event.key) {
    case "Escape":
      event.preventDefault();
      closeMenu(true);
      break;
    case "ArrowDown":
      event.preventDefault();
      moveActive(1);
      break;
    case "ArrowUp":
      event.preventDefault();
      moveActive(-1);
      break;
    case "Enter":
    case " ":
      event.preventDefault();
      if (activeIndex.value >= 0 && props.options[activeIndex.value]) {
        selectValue(props.options[activeIndex.value]!);
      }
      break;
    case "Tab":
      closeMenu(false);
      break;
  }
}

function handleDocumentPointerDown(event: PointerEvent) {
  if (!open.value) return;
  const target = event.target as Node | null;
  if (!target) return;
  if (triggerRef.value?.contains(target) || menuRef.value?.contains(target)) {
    return;
  }
  closeMenu(false);
}

function handleViewportChange() {
  if (open.value) {
    updatePosition();
  }
}

watch(open, (isOpen) => {
  if (typeof window === "undefined") return;
  if (isOpen) {
    window.addEventListener("pointerdown", handleDocumentPointerDown, true);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
  } else {
    window.removeEventListener("pointerdown", handleDocumentPointerDown, true);
    window.removeEventListener("resize", handleViewportChange);
    window.removeEventListener("scroll", handleViewportChange, true);
  }
});

onBeforeUnmount(() => {
  if (typeof window === "undefined") return;
  window.removeEventListener("pointerdown", handleDocumentPointerDown, true);
  window.removeEventListener("resize", handleViewportChange);
  window.removeEventListener("scroll", handleViewportChange, true);
});
</script>

<template>
  <div class="rin-field">
    <label v-if="props.label" :for="props.id" class="rin-field-label">
      {{ props.label }}
    </label>
    <button
      :id="props.id"
      ref="triggerRef"
      type="button"
      role="combobox"
      :disabled="props.disabled"
      aria-haspopup="listbox"
      :aria-expanded="open ? 'true' : 'false'"
      class="rin-select-trigger"
      :data-size="props.size"
      @click="toggleMenu"
      @keydown="handleKeydown"
    >
      <span
        class="rin-text"
        data-truncate="true"
        :data-tone="!selectedOption && props.placeholder ? 'muted' : 'default'"
      >
        {{ displayLabel }}
      </span>
      <ChevronDown class="rin-select-chevron" :data-open="open ? 'true' : undefined" />
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="menuRef"
        role="listbox"
        :style="menuStyle"
        class="rin-select-menu"
      >
        <button
          v-for="(opt, index) in props.options"
          :key="opt.value"
          type="button"
          role="option"
          :aria-selected="opt.value === props.modelValue ? 'true' : 'false'"
          :disabled="opt.disabled"
          class="rin-select-option"
          :data-size="props.size"
          :data-selected="opt.value === props.modelValue ? 'true' : undefined"
          :data-active="activeIndex === index ? 'true' : undefined"
          @click="selectValue(opt)"
          @mouseenter="activeIndex = index"
        >
          <span class="rin-text" data-truncate="true">{{ opt.label }}</span>
          <Check
            v-if="opt.value === props.modelValue"
            width="14"
            height="14"
            class="rin-text"
            data-tone="accent"
          />
        </button>
      </div>
    </Teleport>
  </div>
</template>
