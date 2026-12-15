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
  <div ref="rootRef" class="rin-locale-wrap">
    <RinButton
      variant="ghost"
      size="sm"
      :aria-label="props.ariaLabel"
      :title="props.ariaLabel"
      aria-haspopup="menu"
      :aria-expanded="open ? 'true' : 'false'"
      @click="toggleMenu"
    >
      <Languages width="16" height="16" />
    </RinButton>

    <div v-if="open" role="menu" class="rin-locale-menu" :data-align="props.align">
      <template v-for="item in props.items" :key="item.locale">
        <a
          v-if="item.href"
          :href="item.href"
          role="menuitemradio"
          :aria-checked="item.active ? 'true' : 'false'"
          class="rin-locale-item"
          :data-active="item.active ? 'true' : undefined"
          @click="open = false"
        >
          <span>{{ item.label }}</span>
          <Check v-if="item.active" width="14" height="14" />
        </a>
        <button
          v-else
          type="button"
          role="menuitemradio"
          :aria-checked="item.active ? 'true' : 'false'"
          class="rin-locale-item"
          :data-active="item.active ? 'true' : undefined"
          @click="handleSelect(item.locale)"
        >
          <span>{{ item.label }}</span>
          <Check v-if="item.active" width="14" height="14" />
        </button>
      </template>
    </div>
  </div>
</template>
