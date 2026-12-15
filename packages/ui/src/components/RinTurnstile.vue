<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { getTurnstileApi, loadTurnstileScript } from "../turnstile.ts";

const props = defineProps<{
  siteKey: string;
  modelValue?: string;
  resetKey?: number;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const hostRef = ref<HTMLElement | null>(null);
let widgetId: string | null = null;

async function renderWidget() {
  if (!props.siteKey || !hostRef.value) return;
  try {
    await loadTurnstileScript();
  } catch {
    return;
  }
  const api = getTurnstileApi();
  if (!hostRef.value || !api) return;
  if (widgetId) {
    api.remove(widgetId);
    widgetId = null;
  }
  const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
  widgetId = api.render(hostRef.value, {
    sitekey: props.siteKey,
    theme,
    callback: (token) => emit("update:modelValue", token),
    "expired-callback": () => emit("update:modelValue", ""),
    "error-callback": () => emit("update:modelValue", ""),
  });
}

function reset() {
  emit("update:modelValue", "");
  const api = getTurnstileApi();
  if (widgetId && api) {
    api.reset(widgetId);
  }
}

onMounted(() => {
  void renderWidget();
});

watch(
  () => props.siteKey,
  () => {
    void renderWidget();
  },
);

watch(
  () => props.resetKey,
  () => {
    reset();
  },
);

onUnmounted(() => {
  const api = getTurnstileApi();
  if (widgetId && api) {
    api.remove(widgetId);
    widgetId = null;
  }
});
</script>

<template>
  <div v-if="siteKey" ref="hostRef" class="rin-turnstile-box" />
</template>
