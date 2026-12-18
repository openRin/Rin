<script setup lang="ts">
import { LOCALE_LABELS, type SupportedLocale } from "@openrin/contracts";
import { RinRow } from "@openrin/ui";
import { GripVertical, Plus } from "lucide-vue-next";
import { ref } from "vue";
import type { EditableTranslation } from "../server/entry-meta.ts";

defineProps<{
  translations: readonly EditableTranslation[];
  unusedLocales: readonly SupportedLocale[];
  activeLocale: SupportedLocale;
}>();

const emit = defineEmits<{
  select: [locale: SupportedLocale];
  add: [locale: SupportedLocale];
  reorder: [fromLocale: SupportedLocale, toLocale: SupportedLocale];
}>();

const draggingLocale = ref<SupportedLocale | null>(null);
const dragOverLocale = ref<SupportedLocale | null>(null);

function handleDragStart(loc: SupportedLocale) {
  draggingLocale.value = loc;
}

function handleDragOver(loc: SupportedLocale) {
  if (draggingLocale.value && draggingLocale.value !== loc) {
    dragOverLocale.value = loc;
  }
}

function handleDrop(targetLoc: SupportedLocale) {
  const fromLoc = draggingLocale.value;
  draggingLocale.value = null;
  dragOverLocale.value = null;
  if (fromLoc && fromLoc !== targetLoc) {
    emit("reorder", fromLoc, targetLoc);
  }
}

function handleDragEnd() {
  draggingLocale.value = null;
  dragOverLocale.value = null;
}
</script>

<template>
  <RinRow :gap="2" align="center" wrap>
    <button
      v-for="(tr, idx) in translations"
      :key="tr.locale"
      type="button"
      draggable="true"
      class="admin-locale-tab"
      :data-active="tr.locale === activeLocale ? 'true' : undefined"
      :data-drag-over="dragOverLocale === tr.locale ? 'true' : undefined"
      @click="emit('select', tr.locale)"
      @dragstart="handleDragStart(tr.locale)"
      @dragover.prevent="handleDragOver(tr.locale)"
      @drop.prevent="handleDrop(tr.locale)"
      @dragend="handleDragEnd"
    >
      <GripVertical :size="12" style="opacity: 0.45; cursor: grab;" />
      <span>{{ LOCALE_LABELS[tr.locale] }}</span>
      <span v-if="idx === 0 && translations.length > 1" class="admin-locale-primary">★</span>
    </button>

    <button
      v-for="loc in unusedLocales"
      :key="loc"
      type="button"
      class="admin-locale-tab"
      style="border-style: dashed;"
      @click="emit('add', loc)"
    >
      <Plus :size="12" />
      <span>{{ LOCALE_LABELS[loc] }}</span>
    </button>
  </RinRow>
</template>
