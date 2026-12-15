<script setup lang="ts">
import { Check, Languages } from "lucide-vue-next";
import { onBeforeUnmount, ref, watch } from "vue";
import RinButton from "./RinButton.vue";

export interface RinLocaleMenuItem {
  locale: string;
  label: string;
  href?: string;
  active: boolean;
}

const props = withDefaults(
  defineProps<{
    items: readonly RinLocaleMenuItem[];
    ariaLabel?: string;
    align?: "left" | "right";
  }>(),
  {
    ariaLabel: "Language",
    align: "right",
  },
);

const emit = defineEmits<{
  select: [locale: string];
}>();

const open = ref(false);
const rootRef = ref<HTMLDivElement | null>(null);

function toggleMenu() {
  open.value = !open.value;
}

function handleSelect(locale: string) {
  open.value = false;
  emit("select", locale);
}

function handleDocumentPointerDown(event: PointerEvent) {
  if (!open.value) return;
  const target = event.target as Node | null;
  if (target && rootRef.value?.contains(target)) {
    return;
  }
  open.value = false;
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    open.value = false;
  }
}

watch(open, (isOpen) => {
  if (typeof window === "undefined") return;
  if (isOpen) {
    window.addEventListener("pointerdown", handleDocumentPointerDown, true);
    window.addEventListener("keydown", handleKeydown);
  } else {
    window.removeEventListener("pointerdown", handleDocumentPointerDown, true);
    window.removeEventListener("keydown", handleKeydown);
  }
});

onBeforeUnmount(() => {
  if (typeof window === "undefined") return;
  window.removeEventListener("pointerdown", handleDocumentPointerDown, true);
  window.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
  <div ref="rootRef" class="relative inline-flex">
    <RinButton
      variant="ghost"
      size="sm"
      :aria-label="props.ariaLabel"
      :title="props.ariaLabel"
      aria-haspopup="menu"
      :aria-expanded="open ? 'true' : 'false'"
      @click="toggleMenu"
    >
      <Languages class="w-4 h-4" />
    </RinButton>

    <div
      v-if="open"
      role="menu"
      :class="[
        'absolute top-full mt-1.5 z-50 min-w-36 rounded-[var(--rin-radius-md)] border border-[var(--rin-border)] bg-[var(--rin-surface)] p-1 shadow-lg text-[var(--rin-text)]',
        props.align === 'left' ? 'left-0' : 'right-0',
      ]"
    >
      <template v-for="item in props.items" :key="item.locale">
        <a
          v-if="item.href"
          :href="item.href"
          role="menuitemradio"
          :aria-checked="item.active ? 'true' : 'false'"
          @click="open = false"
          :class="[
            'flex items-center justify-between gap-3 rounded-[var(--rin-radius-sm)] px-2.5 py-1.5 text-xs whitespace-nowrap transition-colors',
            item.active
              ? 'bg-[var(--rin-surface-muted)] font-medium text-[var(--rin-text)]'
              : 'text-[var(--rin-text-muted)] hover:bg-[var(--rin-surface-muted)] hover:text-[var(--rin-text)]',
          ]"
        >
          <span>{{ item.label }}</span>
          <Check v-if="item.active" class="w-3.5 h-3.5 shrink-0" />
        </a>
        <button
          v-else
          type="button"
          role="menuitemradio"
          :aria-checked="item.active ? 'true' : 'false'"
          @click="handleSelect(item.locale)"
          :class="[
            'w-full flex items-center justify-between gap-3 rounded-[var(--rin-radius-sm)] px-2.5 py-1.5 text-xs whitespace-nowrap text-left transition-colors cursor-pointer',
            item.active
              ? 'bg-[var(--rin-surface-muted)] font-medium text-[var(--rin-text)]'
              : 'text-[var(--rin-text-muted)] hover:bg-[var(--rin-surface-muted)] hover:text-[var(--rin-text)]',
          ]"
        >
          <span>{{ item.label }}</span>
          <Check v-if="item.active" class="w-3.5 h-3.5 shrink-0" />
        </button>
      </template>
    </div>
  </div>
</template>
