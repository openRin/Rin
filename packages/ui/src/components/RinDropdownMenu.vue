<script setup lang="ts">
import { MoreHorizontal } from "lucide-vue-next";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "reka-ui";
import type { Component } from "vue";
import RinButton from "./RinButton.vue";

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

function shouldRenderSeparator(idx: number, item: RinDropdownMenuItem): boolean {
  if (idx <= 0) return false;
  if (item.separatorBefore) return true;
  return item.tone === "danger" && props.items[idx - 1]?.tone !== "danger";
}

function handleSelect(item: RinDropdownMenuItem) {
  if (item.disabled) return;
  if (typeof window !== "undefined") {
    window.setTimeout(() => item.onSelect(), 0);
  } else {
    item.onSelect();
  }
}
</script>

<template>
  <DropdownMenuRoot>
    <DropdownMenuTrigger as-child>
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
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        class="rin-dropdown-content"
        :align="props.align"
        :side-offset="props.sideOffset"
      >
        <template v-for="(item, idx) in props.items" :key="item.id">
          <DropdownMenuSeparator
            v-if="shouldRenderSeparator(idx, item)"
            class="rin-dropdown-separator"
          />
          <DropdownMenuItem
            class="rin-dropdown-item"
            :data-tone="item.tone ?? 'default'"
            :disabled="item.disabled"
            @select="handleSelect(item)"
          >
            <component :is="item.icon" v-if="item.icon" :size="14" class="rin-dropdown-item-icon" />
            <span>{{ item.label }}</span>
          </DropdownMenuItem>
        </template>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
