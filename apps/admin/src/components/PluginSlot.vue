<script setup lang="ts">
import type { AdminSlotName } from "@openrin/plugin-kernel/admin";
import { computed } from "vue";
import { getAdminSlotItems } from "../lib/admin-kernel.ts";

const props = defineProps<{
  name: AdminSlotName;
  slotProps?: Record<string, unknown>;
}>();

const items = computed(() => getAdminSlotItems(props.name));
</script>

<template>
  <template v-for="(item, idx) in items" :key="`${item.id}:${idx}`">
    <component :is="item.component" v-bind="slotProps ?? {}" />
  </template>
</template>
