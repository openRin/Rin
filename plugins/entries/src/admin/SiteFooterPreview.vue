<script setup lang="ts">
import { renderSiteFooterHtml } from "@openrin/core";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

const props = defineProps<{
  content: string;
  title: string;
}>();

const MIN_HEIGHT = 48;
const MAX_HEIGHT = 420;
const MSG_TYPE = "rin-footer-preview-height";
const previewId = `rin-fp-${Math.random().toString(36).slice(2, 10)}`;

const iframeRef = ref<HTMLIFrameElement | null>(null);
const frameHeight = ref(MIN_HEIGHT);
const isDark = ref(false);

function readIsDark(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  return (
    root.classList.contains("dark") ||
    root.getAttribute("data-theme") === "dark" ||
    root.getAttribute("data-color-mode") === "dark"
  );
}

const renderedHtml = computed(() => renderSiteFooterHtml(props.content));

const srcdoc = computed(() => {
  const html = renderedHtml.value;
  if (!html) return "";
  const dark = isDark.value;
  const muted = dark ? "#a1a1aa" : "#52525b";
  const text = dark ? "#fafafa" : "#18181b";
  const scheme = dark ? "dark" : "light";
  const openScript = "<script>";
  const closeScript = "</scr" + "ipt>";

  return `<!doctype html>
<html class="${dark ? "dark" : ""}" data-color-mode="${scheme}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  :root { color-scheme: ${scheme}; --rin-text: ${text}; --rin-text-muted: ${muted}; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: var(--rin-text-muted);
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    overflow: hidden;
  }
  .rin-footer-preview-root {
    padding: 0.375rem 0.25rem;
    text-align: center;
    font-size: 0.8125rem;
    line-height: 1.6;
    color: var(--rin-text-muted);
  }
  .rin-footer-preview-root p { margin: 0; }
  .rin-footer-preview-root p + p { margin-top: 0.25rem; }
  .rin-footer-preview-root img { display: inline-block; vertical-align: middle; max-height: 1.25rem; }
  .rin-footer-preview-root a { color: inherit; text-underline-offset: 2px; }
</style>
</head>
<body>
<div class="rin-footer-preview-root" id="rin-footer-root">${html}</div>
${openScript}
(function(){
  var id = ${JSON.stringify(previewId)};
  var root = document.getElementById("rin-footer-root");
  function report(){
    var h = Math.ceil(Math.max(root ? root.scrollHeight : 0, document.documentElement.scrollHeight || 0));
    window.parent.postMessage({ type: ${JSON.stringify(MSG_TYPE)}, id: id, height: h }, "*");
  }
  if (typeof ResizeObserver !== "undefined" && root) {
    new ResizeObserver(report).observe(root);
  }
  window.addEventListener("load", report);
  report();
})();
${closeScript}
</body>
</html>`;
});

let observer: MutationObserver | null = null;

function handleMessage(event: MessageEvent): void {
  if (event.source !== iframeRef.value?.contentWindow) return;
  const data = event.data as { type?: unknown; id?: unknown; height?: unknown } | null;
  if (!data || data.type !== MSG_TYPE || data.id !== previewId) return;
  const next = Number(data.height);
  if (!Number.isFinite(next) || next <= 0) return;
  frameHeight.value = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(next)));
}

onMounted(() => {
  isDark.value = readIsDark();
  if (typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(() => {
      isDark.value = readIsDark();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "data-color-mode"],
    });
  }
  window.addEventListener("message", handleMessage);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  window.removeEventListener("message", handleMessage);
});
</script>

<template>
  <iframe
    v-if="srcdoc"
    ref="iframeRef"
    sandbox="allow-scripts"
    :srcdoc="srcdoc"
    class="site-footer-preview-frame"
    :style="{ height: `${frameHeight}px` }"
    :title="props.title"
  />
</template>

<style scoped lang="less">
.site-footer-preview-frame {
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
  transition: height var(--rin-motion-fast);
}
</style>
