<script setup lang="ts">
import { MoreHorizontal } from "lucide-vue-next";
import { type Component, onBeforeUnmount, ref } from "vue";
import RinButton from "./RinButton.vue";
import RinPopover from "./RinPopover.vue";

export interface RinDropdownMenuItem {
  id: string;
  label: string;
  icon?: Component;
  tone?: "default" | "danger";
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

const props = withDefaults(
  defineProps<{
    items: readonly RinDropdownMenuItem[];
    align?: "start" | "center" | "end";
    sideOffset?: number;
    ariaLabel?: string;
  }>(),
  {
    align: "end",
    sideOffset: 6,
    ariaLabel: "More actions",
  },
);

const open = ref(false);
let selectTimer: number | null = null;

onBeforeUnmount(() => {
  if (selectTimer !== null) {
    window.clearTimeout(selectTimer);
    selectTimer = null;
  }
});

function shouldRenderSeparator(idx: number, item: RinDropdownMenuItem): boolean {
  if (idx <= 0) return false;
  if (item.separatorBefore) return true;
  return item.tone === "danger" && props.items[idx - 1]?.tone !== "danger";
}

function handleSelect(item: RinDropdownMenuItem) {
  if (item.disabled) return;
  open.value = false;
  if (selectTimer !== null) {
    window.clearTimeout(selectTimer);
  }
  selectTimer = window.setTimeout(() => {
    selectTimer = null;
    item.onSelect();
  }, 0);
}
</script>

<template>
  <RinPopover
    v-model:open="open"
    :align="props.align"
    :side-offset="props.sideOffset"
    content-class="rin-dropdown-popover"
  >
    <template #trigger>
      <slot name="trigger">
        <RinButton
          variant="ghost"
          size="sm"
          :aria-label="props.ariaLabel"
          :title="props.ariaLabel"
        >
          <MoreHorizontal :size="15" />
        </RinButton>
      </slot>
    </template>
    <div role="menu" class="rin-dropdown-list">
      <template v-for="(item, idx) in props.items" :key="item.id">
        <div
          v-if="shouldRenderSeparator(idx, item)"
          role="separator"
          class="rin-dropdown-separator"
        />
        <button
          type="button"
          role="menuitem"
          class="rin-dropdown-item"
          :data-tone="item.tone ?? 'default'"
          :disabled="item.disabled"
          @click="handleSelect(item)"
        >
          <component :is="item.icon" v-if="item.icon" :size="14" class="rin-dropdown-item-icon" />
          <span>{{ item.label }}</span>
        </button>
      </template>
    </div>
  </RinPopover>
</template>
