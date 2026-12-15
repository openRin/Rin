<script setup lang="ts">
import type { EntryStatsDTO, SupportedLocale } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import { onMounted, ref } from "vue";

const props = defineProps<{
  entryId: number;
  initialPv: number;
  initialUv: number;
  locale: SupportedLocale;
}>();

const t = createTranslator(props.locale);
const pv = ref(props.initialPv);
const uv = ref(props.initialUv);

onMounted(async () => {
  try {
    const res = await fetch("/api/v1/analytics/visit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entryId: props.entryId }),
    });
    if (res.ok) {
      const data = (await res.json()) as EntryStatsDTO;
      pv.value = data.pv;
      uv.value = data.uv;
    }
  } catch {
    // Non-critical analytics ping
  }
});
</script>

<template>
  <span>·</span>
  <span>{{ t("entry.viewsLabel", { pv, uv }) }}</span>
</template>
