<script setup lang="ts">
import type { SupportedLocale } from "@rin/contracts";
import { createTranslator } from "@rin/i18n";
import { onMounted, onUnmounted, ref } from "vue";

const props = defineProps<{
  hasCode: boolean;
  hasImages: boolean;
  locale: SupportedLocale;
}>();

const t = createTranslator(props.locale);
const lightboxSrc = ref<string | null>(null);

function handleKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    lightboxSrc.value = null;
  }
}

onMounted(() => {
  const copyLabel = t("entry.copyCode");
  const copiedLabel = t("entry.copiedCode");

  if (props.hasCode) {
    const blocks = document.querySelectorAll<HTMLPreElement>(".rin-prose pre");
    for (const pre of blocks) {
      if (pre.dataset.rinEnhanced === "1") continue;
      pre.dataset.rinEnhanced = "1";
      pre.style.position = "relative";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = copyLabel;
      btn.className =
        "absolute top-2 right-2 px-2 py-1 text-[11px] font-sans rounded border border-[var(--rin-border)] bg-[var(--rin-surface)] text-[var(--rin-text-muted)] hover:text-[var(--rin-text)] transition-colors cursor-pointer";
      btn.addEventListener("click", async () => {
        const text = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
        try {
          await navigator.clipboard.writeText(text);
          btn.textContent = copiedLabel;
          setTimeout(() => {
            btn.textContent = copyLabel;
          }, 1500);
        } catch {
          // Clipboard denied
        }
      });
      pre.appendChild(btn);
    }
  }

  if (props.hasImages) {
    const images = document.querySelectorAll<HTMLImageElement>(".rin-prose img");
    for (const img of images) {
      if (img.dataset.rinLightbox === "1") continue;
      img.dataset.rinLightbox = "1";
      img.style.cursor = "zoom-in";
      img.addEventListener("click", () => {
        lightboxSrc.value = img.currentSrc || img.src;
      });
    }
  }

  window.addEventListener("keydown", handleKeydown);
});

onUnmounted(() => {
  window.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
  <div
    v-if="lightboxSrc"
    class="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 cursor-zoom-out"
    @click="lightboxSrc = null"
  >
    <img
      :src="lightboxSrc"
      alt=""
      class="max-h-[90vh] max-w-[92vw] rounded-[var(--rin-radius-md)] shadow-2xl object-contain"
    />
  </div>
</template>
