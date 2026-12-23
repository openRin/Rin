<script setup lang="ts">
import "@openrin/ui/styles/prose.less";
import "../styles/editor.less";
import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { PluginSlot } from "@openrin/admin-ui";
import { renderMarkdownEdgeSync } from "@openrin/markdown/browser";
import { RinButton, RinFileUpload, RinRow } from "@openrin/ui";
import { appendBlurHashFragment } from "@openrin/ui/blurhash";
import {
  Bold,
  Code,
  Columns2,
  Eye,
  Heading2,
  ImagePlus,
  Italic,
  Link2,
  Maximize2,
  Minimize2,
  Pencil,
} from "lucide-vue-next";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useEditorScrollSync } from "../lib/editor-scroll-sync.ts";
import { adminMediaApi } from "../lib/media-api.ts";
import { createPreviewDomPatcher } from "../lib/preview-dom-patcher.ts";
import { type EmbedPreviewFetcher, useEmbedPreview } from "../lib/use-embed-preview.ts";
import { useProsePreview } from "../lib/use-prose-preview.ts";
import {
  handlePreviewImageError,
  useResponsiveMediaPreview,
} from "../lib/use-responsive-media-preview.ts";

const props = defineProps<{
  modelValue: string;
  placeholder?: string;
  entrySlug?: string;
  entryId?: number | null;
  locale?: string;
  allowRawHtml?: boolean;
  rawHtmlPreviewNotice?: string;
  rawHtmlTitle?: string;
  embedPreviewFetcher?: EmbedPreviewFetcher;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const { t } = useAdminI18n();

const textareaRef = ref<HTMLTextAreaElement | null>(null);
const previewRef = ref<HTMLElement | null>(null);
const viewMode = ref<"split" | "edit" | "preview">(window.innerWidth < 768 ? "edit" : "split");
const previewHtml = ref("");
const rawPreviewSrcdoc = ref("");
const { run: runPreviewEnhancements } = useProsePreview(previewRef, {
  isEnabled: () => viewMode.value !== "edit" && !props.allowRawHtml,
});
const isFullscreen = ref(false);
const { ensureMediaVariantsLoaded, mergeUploadedAsset, rewriteHtml } =
  useResponsiveMediaPreview("md");

const renderedPreviewHtml = computed(() => rewriteHtml(previewHtml.value));
const patcher = createPreviewDomPatcher();
const embedPreview = useEmbedPreview({
  fetcher: props.embedPreviewFetcher,
  missingLabel: () => t("adminEditor.embedNotFound"),
  errorLabel: () => t("adminEditor.embedLoadFailed"),
});
const scrollSync = useEditorScrollSync({
  textareaRef,
  previewRef,
  getSource: () => props.modelValue,
  isEnabled: () => viewMode.value === "split",
});

function toggleFullscreen() {
  isFullscreen.value = !isFullscreen.value;
}

function handleEscapeKey(ev: KeyboardEvent) {
  if (ev.key === "Escape" && isFullscreen.value) {
    isFullscreen.value = false;
  }
}

let renderTimer: ReturnType<typeof setTimeout> | null = null;
let previewDirty = true;
let lastScheduledSource: string | null = null;
let lastCompiledSource: string | null = null;

function applyPreviewPatch(html: string) {
  const el = previewRef.value;
  if (!el || viewMode.value === "edit") return;
  const wasPinned = scrollSync.isEditorPinnedToBottom();
  const res = patcher.patch(el, html);
  const finishLayout = () => {
    patcher.clearHeightLocks();
    scrollSync.invalidateAnchors();
    scrollSync.syncIfPinnedToBottom(wasPinned);
  };
  if (res.changed) {
    scrollSync.invalidateAnchors();
    scrollSync.syncIfPinnedToBottom(wasPinned);
  }
  embedPreview.hydrate(el, {
    locale: props.locale || "zh-CN",
    entrySlug: props.entrySlug || "",
    onLayoutChange: finishLayout,
  });
  if (res.needsEnhance) {
    void runPreviewEnhancements().then(finishLayout);
  } else {
    patcher.clearHeightLocks();
  }
}

function buildRawPreviewDoc(source: string): string {
  const trimmed = source.trim();
  if (!trimmed) return "";
  if (/^(?:<!doctype\b|<html\b)/i.test(trimmed)) return source;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:16px;font-family:system-ui,-apple-system,sans-serif;line-height:1.6}</style></head><body>${source}</body></html>`;
}

function triggerPreview(source: string) {
  if (viewMode.value === "edit") {
    previewDirty = true;
    return;
  }
  if (source === lastCompiledSource && !previewDirty) {
    return;
  }
  if (props.allowRawHtml) {
    rawPreviewSrcdoc.value = buildRawPreviewDoc(source);
    lastCompiledSource = source;
    lastScheduledSource = source;
    previewDirty = false;
    return;
  }
  const compiled = renderMarkdownEdgeSync(source, { allowStyleBlocks: true });
  previewHtml.value = compiled.renderedHtml;
  lastCompiledSource = source;
  lastScheduledSource = source;
  previewDirty = false;
  if (compiled.renderedHtml.includes("<img")) {
    ensureMediaVariantsLoaded();
  }
}

function schedulePreview(source: string) {
  if (viewMode.value === "edit") {
    previewDirty = true;
    return;
  }
  if (source === lastScheduledSource && renderTimer) {
    return;
  }
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }
  if (source === lastCompiledSource && !previewDirty) {
    lastScheduledSource = source;
    return;
  }
  lastScheduledSource = source;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    triggerPreview(source);
  }, 150);
}

function updateText(nextText: string, selStart?: number, selEnd?: number) {
  emit("update:modelValue", nextText);
  if (selStart !== undefined) {
    void nextTick().then(() => {
      const el = textareaRef.value;
      if (!el) return;
      el.focus();
      el.setSelectionRange(selStart, selEnd ?? selStart);
    });
  }
}

function insertSnippet(before: string, after = "") {
  const el = textareaRef.value;
  if (!el) return;
  const from = el.selectionStart ?? props.modelValue.length;
  const to = el.selectionEnd ?? from;
  const selected = props.modelValue.slice(from, to);
  const replacement = `${before}${selected}${after}`;
  const nextText = `${props.modelValue.slice(0, from)}${replacement}${props.modelValue.slice(to)}`;
  updateText(nextText, from + before.length, from + before.length + selected.length);
}

function insertBlock(blockMarkdown: string) {
  const trimmed = blockMarkdown.trim();
  if (!trimmed) return;
  const el = textareaRef.value;
  const text = props.modelValue;
  const from = el?.selectionStart ?? text.length;
  const to = el?.selectionEnd ?? from;
  const before = text.slice(0, from);
  const after = text.slice(to);
  const prefix =
    before.length === 0 ? "" : before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const suffix =
    after.length === 0
      ? "\n"
      : after.startsWith("\n\n")
        ? ""
        : after.startsWith("\n")
          ? "\n"
          : "\n\n";
  const replacement = `${prefix}${trimmed}${suffix}`;
  const nextText = `${before}${replacement}${after}`;
  const cursor = from + replacement.length;
  updateText(nextText, cursor, cursor);
}

function handleInput(event: Event) {
  const text = (event.target as HTMLTextAreaElement).value;
  emit("update:modelValue", text);
}

function indentSelection(outdent: boolean) {
  const el = textareaRef.value;
  if (!el) return;
  const text = props.modelValue;
  const from = el.selectionStart ?? text.length;
  const to = el.selectionEnd ?? from;
  const lineStart = text.lastIndexOf("\n", Math.max(0, from - 1)) + 1;
  const lineEndIdx = text.indexOf("\n", to);
  const blockEnd = lineEndIdx === -1 ? text.length : lineEndIdx;
  const block = text.slice(lineStart, blockEnd);
  const lines = block.split("\n");
  let firstDelta = 0;
  let totalDelta = 0;
  const nextLines = lines.map((line, idx) => {
    if (outdent) {
      const removed = line.startsWith("  ")
        ? 2
        : line.startsWith(" ") || line.startsWith("\t")
          ? 1
          : 0;
      if (idx === 0) firstDelta = -removed;
      totalDelta -= removed;
      return line.slice(removed);
    }
    if (idx === 0) firstDelta = 2;
    totalDelta += 2;
    return `  ${line}`;
  });
  const nextText = `${text.slice(0, lineStart)}${nextLines.join("\n")}${text.slice(blockEnd)}`;
  const nextFrom = Math.max(lineStart, from + firstDelta);
  const nextTo = Math.max(nextFrom, to + totalDelta);
  updateText(nextText, nextFrom, nextTo);
}

let escapeTabOnce = false;

function clearEscapeTab() {
  escapeTabOnce = false;
}

function handleEditorKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    if (!isFullscreen.value) {
      escapeTabOnce = true;
    }
    return;
  }
  if (event.key === "Tab") {
    if (escapeTabOnce) {
      escapeTabOnce = false;
      return;
    }
    event.preventDefault();
    indentSelection(event.shiftKey);
    return;
  }
  if (event.key !== "Shift") {
    escapeTabOnce = false;
  }
  // Keep Ctrl/Cmd+] to indent and Ctrl/Cmd+[ to outdent as alternatives to Tab / Shift+Tab.
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
    if (event.key === "]") {
      event.preventDefault();
      indentSelection(false);
      return;
    }
    if (event.key === "[") {
      event.preventDefault();
      indentSelection(true);
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "b") {
      event.preventDefault();
      insertSnippet("**", "**");
    } else if (key === "i") {
      event.preventDefault();
      insertSnippet("*", "*");
    } else if (key === "k") {
      event.preventDefault();
      insertSnippet("[", "](https://)");
    }
  }
}

async function handleImageFile(file: File) {
  try {
    const { item, blurhashMeta } = await adminMediaApi.uploadMedia(file);
    mergeUploadedAsset(item);
    const targetUrl = blurhashMeta ? appendBlurHashFragment(item.url, blurhashMeta) : item.url;
    insertSnippet(`![${file.name}](${targetUrl})`, "");
  } catch (err) {
    toastApiError(err, t("adminEditor.imageUploadFailed"));
  }
}

function handleFileSelect(files: File[]) {
  const file = files[0];
  if (file) void handleImageFile(file);
}

function handlePaste(event: ClipboardEvent) {
  const file = event.clipboardData?.files?.[0];
  if (file?.type.startsWith("image/")) {
    event.preventDefault();
    void handleImageFile(file);
  }
}

function handleDrop(event: DragEvent) {
  const file = event.dataTransfer?.files?.[0];
  if (file?.type.startsWith("image/")) {
    event.preventDefault();
    void handleImageFile(file);
  }
}

onMounted(() => {
  window.addEventListener("keydown", handleEscapeKey);
  if (viewMode.value !== "edit") {
    triggerPreview(props.modelValue);
    void nextTick().then(() => applyPreviewPatch(renderedPreviewHtml.value));
  } else {
    previewDirty = true;
  }
});

watch(viewMode, (mode) => {
  if (mode === "edit") return;
  if (previewDirty) {
    if (renderTimer) {
      clearTimeout(renderTimer);
      renderTimer = null;
    }
    triggerPreview(props.modelValue);
  }
  void nextTick().then(() => {
    applyPreviewPatch(renderedPreviewHtml.value);
    if (mode === "split") {
      scrollSync.syncPreviewToEditorNow();
    }
  });
});

watch(isFullscreen, () => {
  void nextTick().then(() => {
    scrollSync.invalidateAnchors();
    if (viewMode.value === "split") {
      scrollSync.syncPreviewToEditorNow();
    }
  });
});

watch(
  renderedPreviewHtml,
  (html) => {
    if (viewMode.value !== "edit") {
      applyPreviewPatch(html);
    }
  },
  { flush: "post" },
);

watch(
  () => props.modelValue,
  (nextVal) => {
    schedulePreview(nextVal);
  },
);

watch(
  () => props.allowRawHtml,
  () => {
    previewDirty = true;
    lastCompiledSource = null;
    if (viewMode.value !== "edit") {
      triggerPreview(props.modelValue);
      if (!props.allowRawHtml) {
        void nextTick().then(() => applyPreviewPatch(renderedPreviewHtml.value));
      }
    }
  },
);

watch(
  () => props.locale,
  () => {
    const el = previewRef.value;
    if (!el || viewMode.value === "edit") return;
    embedPreview.hydrate(el, {
      locale: props.locale || "zh-CN",
      entrySlug: props.entrySlug || "",
      onLayoutChange: () => {
        scrollSync.invalidateAnchors();
      },
    });
  },
);

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleEscapeKey);
  if (renderTimer) clearTimeout(renderTimer);
  embedPreview.dispose();
  patcher.reset();
  scrollSync.dispose();
});
</script>

<template>
  <div class="admin-editor-box" :data-fullscreen="isFullscreen ? 'true' : undefined">
    <RinRow :gap="2" align="center" justify="between" wrap class="admin-editor-toolbar">
      <RinRow :gap="1" align="center" wrap>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.heading')" :aria-label="t('adminEditor.heading')" @click="insertSnippet('## ', '')">
          <Heading2 :size="15" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.bold')" :aria-label="t('adminEditor.bold')" @click="insertSnippet('**', '**')">
          <Bold :size="15" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.italic')" :aria-label="t('adminEditor.italic')" @click="insertSnippet('*', '*')">
          <Italic :size="15" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.codeBlock')" :aria-label="t('adminEditor.codeBlock')" @click="insertSnippet('\n```ts\n', '\n```\n')">
          <Code :size="15" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.link')" :aria-label="t('adminEditor.link')" @click="insertSnippet('[', '](https://)')">
          <Link2 :size="15" />
        </RinButton>
        <RinFileUpload variant="button" accept="image/*" @select="handleFileSelect">
          <RinButton variant="ghost" size="sm" :title="t('adminEditor.uploadImage')" :aria-label="t('adminEditor.uploadImage')">
            <ImagePlus :size="15" />
          </RinButton>
        </RinFileUpload>
        <PluginSlot
          name="editor:toolbar"
          :slot-props="{
            insertSnippet,
            insertBlock,
            entrySlug: props.entrySlug ?? '',
            entryId: props.entryId ?? null,
            locale: props.locale ?? '',
          }"
        />
      </RinRow>

      <RinRow :gap="1" align="center" wrap>
        <RinButton :variant="viewMode === 'edit' ? 'secondary' : 'ghost'" size="sm" :title="t('adminEditor.modeEdit')" :aria-label="t('adminEditor.modeEdit')" :aria-pressed="viewMode === 'edit'" @click="viewMode = 'edit'">
          <Pencil :size="14" />
        </RinButton>
        <RinButton :variant="viewMode === 'split' ? 'secondary' : 'ghost'" size="sm" :title="t('adminEditor.modeSplit')" :aria-label="t('adminEditor.modeSplit')" :aria-pressed="viewMode === 'split'" @click="viewMode = 'split'">
          <Columns2 :size="14" />
        </RinButton>
        <RinButton :variant="viewMode === 'preview' ? 'secondary' : 'ghost'" size="sm" :title="t('adminEditor.modePreview')" :aria-label="t('adminEditor.modePreview')" :aria-pressed="viewMode === 'preview'" @click="viewMode = 'preview'">
          <Eye :size="14" />
        </RinButton>
        <RinButton
          variant="ghost"
          size="sm"
          :title="isFullscreen ? t('adminEditor.exitFullscreen') : t('adminEditor.fullscreen')"
          :aria-label="isFullscreen ? t('adminEditor.exitFullscreen') : t('adminEditor.fullscreen')"
          :aria-pressed="isFullscreen"
          @click="toggleFullscreen"
        >
          <Minimize2 v-if="isFullscreen" :size="14" />
          <Maximize2 v-else :size="14" />
        </RinButton>
      </RinRow>
    </RinRow>

    <div class="admin-editor-split" :data-split="viewMode === 'split' ? 'true' : undefined">
      <textarea
        v-show="viewMode !== 'preview'"
        ref="textareaRef"
        :value="props.modelValue"
        :placeholder="props.placeholder"
        :aria-label="props.placeholder || t('adminEditor.modeEdit')"
        class="admin-editor-textarea"
        spellcheck="false"
        @input="handleInput"
        @scroll="scrollSync.onEditorScroll"
        @wheel.passive="scrollSync.onEditorUserInteract"
        @pointerdown.passive="scrollSync.onEditorUserInteract"
        @touchstart.passive="scrollSync.onEditorUserInteract"
        @keydown="handleEditorKeydown"
        @blur="clearEscapeTab"
        @paste="handlePaste"
        @drop="handleDrop"
      />
      <div v-if="props.allowRawHtml" v-show="viewMode !== 'edit'" class="admin-editor-raw-preview">
        <div v-if="props.rawHtmlPreviewNotice" class="admin-editor-raw-preview-note">
          {{ props.rawHtmlPreviewNotice }}
        </div>
        <iframe
          class="admin-editor-raw-preview-frame"
          sandbox="allow-scripts allow-forms"
          referrerpolicy="no-referrer"
          :title="props.rawHtmlTitle || 'Raw HTML'"
          :srcdoc="rawPreviewSrcdoc"
        />
      </div>
      <div
        v-else
        v-show="viewMode !== 'edit'"
        ref="previewRef"
        class="admin-editor-preview rin-prose"
        @scroll="scrollSync.onPreviewScroll"
        @wheel.passive="scrollSync.onPreviewUserInteract"
        @pointerdown.passive="scrollSync.onPreviewUserInteract"
        @touchstart.passive="scrollSync.onPreviewUserInteract"
        @load.capture="scrollSync.invalidateAnchors"
        @error.capture="handlePreviewImageError"
      />
    </div>
  </div>
</template>
