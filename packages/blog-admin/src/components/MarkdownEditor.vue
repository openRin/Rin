<script setup lang="ts">
import "@openrin/ui/styles/prose.less";
import "../styles/editor.less";
import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import {
  buildMediaVariantsLookup,
  type MediaAssetDTO,
  type MediaVariantDTO,
  rewriteResponsiveImagesInHtml,
} from "@openrin/contracts";
import { renderMarkdownEdgeSync } from "@openrin/markdown/browser";
import { RinButton, RinFileUpload, RinRow } from "@openrin/ui";
import { appendBlurHashFragment, encodeImageFileBlurHash } from "@openrin/ui/blurhash";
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
import { adminMediaApi } from "../lib/media-api.ts";
import { handlePreviewImageError, useProsePreview } from "../lib/use-prose-preview.ts";

const props = defineProps<{
  modelValue: string;
  placeholder?: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const { t } = useAdminI18n();

const textareaRef = ref<HTMLTextAreaElement | null>(null);
const previewRef = ref<HTMLElement | null>(null);
const viewMode = ref<"split" | "edit" | "preview">(window.innerWidth < 768 ? "edit" : "split");
const previewHtml = ref("");
const { run: runPreviewEnhancements } = useProsePreview(previewRef, {
  isEnabled: () => viewMode.value !== "edit",
});
const isFullscreen = ref(false);
const variantsByUrl = ref<Map<string, readonly MediaVariantDTO[]>>(new Map());
let mediaFetchPromise: Promise<void> | null = null;

function syncVariantsFromAssets(items: readonly MediaAssetDTO[]) {
  variantsByUrl.value = buildMediaVariantsLookup(items);
}

const initialMedia = adminMediaApi.peekMedia();
if (initialMedia?.items?.length) {
  syncVariantsFromAssets(initialMedia.items);
}

function ensureMediaVariantsLoaded() {
  if (mediaFetchPromise) return;
  mediaFetchPromise = adminMediaApi
    .listMedia()
    .then((res) => {
      syncVariantsFromAssets(res.items);
    })
    .catch(() => {
      mediaFetchPromise = null;
    });
}

const renderedPreviewHtml = computed(() =>
  rewriteResponsiveImagesInHtml(previewHtml.value, "md", variantsByUrl.value),
);

function toggleFullscreen() {
  isFullscreen.value = !isFullscreen.value;
}

function handleEscapeKey(ev: KeyboardEvent) {
  if (ev.key === "Escape" && isFullscreen.value) {
    isFullscreen.value = false;
  }
}

let renderTimer: ReturnType<typeof setTimeout> | null = null;

function triggerPreview(source: string) {
  const compiled = renderMarkdownEdgeSync(source, { allowStyleBlocks: true });
  previewHtml.value = compiled.renderedHtml;
  if (compiled.renderedHtml.includes("<img")) {
    ensureMediaVariantsLoaded();
  }
}

function schedulePreview(source: string) {
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    triggerPreview(source);
  }, 100);
}

function updateText(nextText: string, selStart?: number, selEnd?: number) {
  emit("update:modelValue", nextText);
  schedulePreview(nextText);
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

function handleInput(event: Event) {
  const text = (event.target as HTMLTextAreaElement).value;
  emit("update:modelValue", text);
  schedulePreview(text);
}

function handleEditorKeydown(event: KeyboardEvent) {
  if (event.key === "Tab") {
    event.preventDefault();
    insertSnippet("  ", "");
    return;
  }
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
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
    const [{ item }, blurHashMeta] = await Promise.all([
      adminMediaApi.uploadMedia(file),
      encodeImageFileBlurHash(file).catch(() => null),
    ]);
    const cached = adminMediaApi.peekMedia();
    if (cached?.items) {
      syncVariantsFromAssets(cached.items);
    } else if (item.variants?.length) {
      const next = new Map(variantsByUrl.value);
      for (const [k, v] of buildMediaVariantsLookup([item])) {
        next.set(k, v);
      }
      variantsByUrl.value = next;
    }
    const targetUrl = blurHashMeta ? appendBlurHashFragment(item.url, blurHashMeta) : item.url;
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
  triggerPreview(props.modelValue);
  void nextTick().then(runPreviewEnhancements);
});

watch(
  [renderedPreviewHtml, viewMode],
  () => {
    runPreviewEnhancements();
  },
  { flush: "post" },
);

watch(
  () => props.modelValue,
  (nextVal) => {
    schedulePreview(nextVal);
  },
);

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleEscapeKey);
  if (renderTimer) clearTimeout(renderTimer);
});
</script>

<template>
  <div class="admin-editor-box" :data-fullscreen="isFullscreen ? 'true' : undefined">
    <RinRow :gap="2" align="center" justify="between" wrap class="admin-editor-toolbar">
      <RinRow :gap="1" align="center" wrap>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.heading')" @click="insertSnippet('## ', '')">
          <Heading2 :size="15" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.bold')" @click="insertSnippet('**', '**')">
          <Bold :size="15" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.italic')" @click="insertSnippet('*', '*')">
          <Italic :size="15" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.codeBlock')" @click="insertSnippet('\n```ts\n', '\n```\n')">
          <Code :size="15" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.link')" @click="insertSnippet('[', '](https://)')">
          <Link2 :size="15" />
        </RinButton>
        <RinFileUpload variant="button" accept="image/*" @select="handleFileSelect">
          <RinButton variant="ghost" size="sm" :title="t('adminEditor.uploadImage')">
            <ImagePlus :size="15" />
          </RinButton>
        </RinFileUpload>
      </RinRow>

      <RinRow :gap="1" align="center" wrap>
        <RinButton :variant="viewMode === 'edit' ? 'secondary' : 'ghost'" size="sm" :title="t('adminEditor.modeEdit')" @click="viewMode = 'edit'">
          <Pencil :size="14" />
        </RinButton>
        <RinButton :variant="viewMode === 'split' ? 'secondary' : 'ghost'" size="sm" :title="t('adminEditor.modeSplit')" @click="viewMode = 'split'">
          <Columns2 :size="14" />
        </RinButton>
        <RinButton :variant="viewMode === 'preview' ? 'secondary' : 'ghost'" size="sm" :title="t('adminEditor.modePreview')" @click="viewMode = 'preview'">
          <Eye :size="14" />
        </RinButton>
        <RinButton
          variant="ghost"
          size="sm"
          :title="isFullscreen ? t('adminEditor.exitFullscreen') : t('adminEditor.fullscreen')"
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
        class="admin-editor-textarea"
        spellcheck="false"
        @input="handleInput"
        @keydown="handleEditorKeydown"
        @paste="handlePaste"
        @drop="handleDrop"
      />
      <div
        v-show="viewMode !== 'edit'"
        ref="previewRef"
        class="admin-editor-preview rin-prose"
        @error.capture="handlePreviewImageError"
        v-html="renderedPreviewHtml"
      />
    </div>
  </div>
</template>
