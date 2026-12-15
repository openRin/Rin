<script setup lang="ts">
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import type { CompiledMarkdownResult } from "@rin/markdown/browser";
import { RinButton, RinFileUpload, RinRow, toast } from "@rin/ui";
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
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ApiClientError, apiClient } from "../lib/api-client.ts";
import { useAdminI18n } from "../lib/i18n.ts";
import { compileMarkdownInBrowser } from "../lib/markdown-renderer.ts";

const props = defineProps<{
  modelValue: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
  compiled: [result: CompiledMarkdownResult];
}>();

const { t } = useAdminI18n();

const editorHost = ref<HTMLElement | null>(null);
const viewMode = ref<"split" | "edit" | "preview">(
  typeof window !== "undefined" && window.innerWidth < 768 ? "edit" : "split",
);
const previewHtml = ref("");
const rendering = ref(false);
const isFullscreen = ref(false);

function toggleFullscreen() {
  isFullscreen.value = !isFullscreen.value;
}

function handleEscapeKey(ev: KeyboardEvent) {
  if (ev.key === "Escape" && isFullscreen.value) {
    isFullscreen.value = false;
  }
}

let cmView: EditorView | null = null;
let renderTimer: ReturnType<typeof setTimeout> | null = null;

async function triggerPreview(source: string) {
  rendering.value = true;
  try {
    const compiled = await compileMarkdownInBrowser(source);
    previewHtml.value = compiled.renderedHtml;
    emit("compiled", compiled);
  } finally {
    rendering.value = false;
  }
}

function schedulePreview(source: string) {
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    void triggerPreview(source);
  }, 250);
}

function insertSnippet(before: string, after = "") {
  if (!cmView) return;
  const { from, to } = cmView.state.selection.main;
  const selected = cmView.state.sliceDoc(from, to);
  const replacement = `${before}${selected}${after}`;
  cmView.dispatch({
    changes: { from, to, insert: replacement },
    selection: {
      anchor: from + before.length,
      head: from + before.length + selected.length,
    },
  });
  cmView.focus();
}

async function handleImageFile(file: File) {
  try {
    const { item } = await apiClient.uploadMedia(file);
    insertSnippet(`![${file.name}](${item.url})`, "");
  } catch (err) {
    toast.error(err instanceof ApiClientError ? err.message : t("adminEditor.imageUploadFailed"));
  }
}

function handleFileSelect(files: File[]) {
  const file = files[0];
  if (file) {
    void handleImageFile(file);
  }
}

onMounted(() => {
  if (!editorHost.value) return;
  const isDark = document.documentElement.classList.contains("dark");

  const extensions = [
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    markdown({ codeLanguages: languages }),
    EditorView.lineWrapping,
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const text = update.state.doc.toString();
        emit("update:modelValue", text);
        schedulePreview(text);
      }
    }),
    EditorView.domEventHandlers({
      paste(event) {
        const file = event.clipboardData?.files?.[0];
        if (file?.type.startsWith("image/")) {
          event.preventDefault();
          void handleImageFile(file);
          return true;
        }
        return false;
      },
      drop(event) {
        const file = event.dataTransfer?.files?.[0];
        if (file?.type.startsWith("image/")) {
          event.preventDefault();
          void handleImageFile(file);
          return true;
        }
        return false;
      },
    }),
    EditorView.theme({
      "&": { height: "100%", fontSize: "14px" },
      "&.cm-focused": { outline: "none" },
      ".cm-scroller": {
        overflow: "auto",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      },
      ".cm-content": { padding: "12px" },
    }),
  ];

  if (isDark) {
    extensions.push(oneDark);
  }

  cmView = new EditorView({
    state: EditorState.create({
      doc: props.modelValue,
      extensions,
    }),
    parent: editorHost.value,
  });

  window.addEventListener("keydown", handleEscapeKey);
  void triggerPreview(props.modelValue);
});

watch(
  () => props.modelValue,
  (nextVal) => {
    if (!cmView) return;
    const current = cmView.state.doc.toString();
    if (nextVal !== current) {
      cmView.dispatch({
        changes: { from: 0, to: current.length, insert: nextVal },
      });
      schedulePreview(nextVal);
    }
  },
);

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleEscapeKey);
  if (renderTimer) clearTimeout(renderTimer);
  cmView?.destroy();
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
        <span v-if="rendering" class="rin-text" data-size="xs" data-tone="muted" style="margin-right: 0.5rem;">
          {{ t("adminEditor.rendering") }}
        </span>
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
      <div v-show="viewMode !== 'preview'" ref="editorHost" class="admin-editor-cm-host" />
      <div
        v-show="viewMode !== 'edit'"
        class="admin-editor-preview rin-prose"
        v-html="previewHtml"
      />
    </div>
  </div>
</template>
