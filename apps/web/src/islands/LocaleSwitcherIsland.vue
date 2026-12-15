<script setup lang="ts">
import type { ThemeLocaleLink } from "@rin/theme-sdk";
import { RinLocaleMenu } from "@rin/ui";
import { computed } from "vue";

const props = defineProps<{
  links: readonly ThemeLocaleLink[];
  label: string;
}>();

const menuItems = computed(() =>
  props.links.map((link) => ({
    locale: link.locale,
    label: link.label,
    href: link.href,
    active: link.active,
  })),
);
</script>

<template>
  <RinLocaleMenu :items="menuItems" :aria-label="props.label" align="right" />
</template>
