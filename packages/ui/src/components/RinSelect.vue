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
  <div class="flex flex-col gap-1.5 min-w-0">
    <label
      v-if="props.label"
      :for="props.id"
      class="text-xs font-medium text-[var(--rin-text)] leading-5 truncate"
    >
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
      @click="toggleMenu"
      @keydown="handleKeydown"
      :class="[
        'w-full flex items-center justify-between gap-2 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] text-left text-[var(--rin-text)] transition-colors hover:border-[var(--rin-text-muted)] focus:border-[var(--rin-accent)] focus:outline-none disabled:opacity-50 cursor-pointer',
        props.size === 'sm' ? 'h-8 px-2.5 text-xs' : 'h-9 px-3 text-sm',
      ]"
    >
      <span class="truncate" :class="!selectedOption && props.placeholder ? 'text-[var(--rin-text-muted)]' : ''">
        {{ displayLabel }}
      </span>
      <ChevronDown
        class="w-3.5 h-3.5 shrink-0 text-[var(--rin-text-muted)] transition-transform duration-150"
        :class="open ? 'rotate-180' : ''"
      />
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="menuRef"
        role="listbox"
        :style="menuStyle"
        class="fixed z-[100] rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] p-1 shadow-lg max-h-60 overflow-y-auto text-[var(--rin-text)]"
      >
        <button
          v-for="(opt, index) in props.options"
          :key="opt.value"
          type="button"
          role="option"
          :aria-selected="opt.value === props.modelValue ? 'true' : 'false'"
          :disabled="opt.disabled"
          @click="selectValue(opt)"
          @mouseenter="activeIndex = index"
          :class="[
            'w-full flex items-center justify-between gap-2 rounded-[var(--rin-radius-sm)] px-2.5 py-1.5 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none',
            props.size === 'sm' ? 'text-xs' : 'text-sm',
            opt.value === props.modelValue
              ? 'bg-[var(--rin-surface-muted)] font-medium text-[var(--rin-text)]'
              : activeIndex === index
                ? 'bg-[var(--rin-surface-muted)]/70 text-[var(--rin-text)]'
                : 'text-[var(--rin-text)] hover:bg-[var(--rin-surface-muted)]',
          ]"
        >
          <span class="truncate">{{ opt.label }}</span>
          <Check
            v-if="opt.value === props.modelValue"
            class="w-3.5 h-3.5 shrink-0 text-[var(--rin-accent)]"
          />
        </button>
      </div>
    </Teleport>
  </div>
</template>
