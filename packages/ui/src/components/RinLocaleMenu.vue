<script setup lang="ts">
import { Check, Languages } from "lucide-vue-next";
import { ref } from "vue";
import { useDismissableLayer } from "../composables/useDismissableLayer.ts";
import RinButton from "./RinButton.vue";

export interface RinLocaleMenuItem {
  locale: string;
  label: string;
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

useDismissableLayer({
  open,
  refs: [rootRef],
  onDismiss: () => {
    open.value = false;
  },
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
      <Languages :size="16" />
    </RinButton>

    <div v-if="open" role="menu" class="rin-locale-menu" :data-align="props.align">
      <template v-for="item in props.items" :key="item.locale">
        <button
          type="button"
          role="menuitemradio"
          :aria-checked="item.active ? 'true' : 'false'"
          class="rin-locale-item"
          :data-active="item.active ? 'true' : undefined"
          @click="handleSelect(item.locale)"
        >
          <span>{{ item.label }}</span>
          <Check v-if="item.active" :size="14" />
        </button>
      </template>
    </div>
  </div>
</template>
