<script setup lang="ts">
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import type { CompiledMarkdownResult } from "@rin/markdown/browser";
import { RinButton } from "@rin/ui";
import {
  Bold,
  Code,
  Columns2,
  Eye,
  Heading2,
  ImagePlus,
  Italic,
  Link2,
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
const fileInput = ref<HTMLInputElement | null>(null);
const viewMode = ref<"split" | "edit" | "preview">("split");
const previewHtml = ref("");
const rendering = ref(false);
const uploadError = ref("");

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
  uploadError.value = "";
  try {
    const { item } = await apiClient.uploadMedia(file);
    insertSnippet(`![${file.name}](${item.url})`, "");
  } catch (err) {
    uploadError.value =
      err instanceof ApiClientError ? err.message : t("adminEditor.imageUploadFailed");
  }
}

function handleFileSelect(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) {
    void handleImageFile(file);
  }
  input.value = "";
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
      "&": { height: "540px", fontSize: "14px" },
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
  if (renderTimer) clearTimeout(renderTimer);
  cmView?.destroy();
});
</script>

<template>
  <div class="rounded-[var(--rin-radius-lg)] border border-[var(--rin-border)] bg-[var(--rin-surface)] overflow-hidden">
    <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[var(--rin-border)] bg-[var(--rin-surface-muted)]">
      <div class="flex items-center gap-1">
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.heading')" @click="insertSnippet('## ', '')">
          <Heading2 class="w-4 h-4" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.bold')" @click="insertSnippet('**', '**')">
          <Bold class="w-4 h-4" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.italic')" @click="insertSnippet('*', '*')">
          <Italic class="w-4 h-4" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.codeBlock')" @click="insertSnippet('\n```ts\n', '\n```\n')">
          <Code class="w-4 h-4" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.link')" @click="insertSnippet('[', '](https://)')">
          <Link2 class="w-4 h-4" />
        </RinButton>
        <RinButton variant="ghost" size="sm" :title="t('adminEditor.uploadImage')" @click="fileInput?.click()">
          <ImagePlus class="w-4 h-4" />
        </RinButton>
        <input ref="fileInput" type="file" accept="image/*" class="hidden" @change="handleFileSelect" />
      </div>

      <div class="flex items-center gap-1">
        <span v-if="rendering" class="text-[11px] text-[var(--rin-text-muted)] mr-2">{{ t("adminEditor.rendering") }}</span>
        <RinButton :variant="viewMode === 'edit' ? 'secondary' : 'ghost'" size="sm" :title="t('adminEditor.modeEdit')" @click="viewMode = 'edit'">
          <Pencil class="w-3.5 h-3.5" />
        </RinButton>
        <RinButton :variant="viewMode === 'split' ? 'secondary' : 'ghost'" size="sm" :title="t('adminEditor.modeSplit')" @click="viewMode = 'split'">
          <Columns2 class="w-3.5 h-3.5" />
        </RinButton>
        <RinButton :variant="viewMode === 'preview' ? 'secondary' : 'ghost'" size="sm" :title="t('adminEditor.modePreview')" @click="viewMode = 'preview'">
          <Eye class="w-3.5 h-3.5" />
        </RinButton>
      </div>
    </div>

    <p v-if="uploadError" class="px-3 py-1.5 text-xs text-[var(--rin-danger)] bg-[var(--rin-danger)]/10">
      {{ uploadError }}
    </p>

    <div
      :class="[
        'grid',
        viewMode === 'split' ? 'grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--rin-border)]' : 'grid-cols-1',
      ]"
    >
      <div v-show="viewMode !== 'preview'" ref="editorHost" class="min-w-0" />
      <div
        v-show="viewMode !== 'edit'"
        class="h-[540px] overflow-y-auto p-5 rin-prose bg-[var(--rin-bg)]"
        v-html="previewHtml"
      />
    </div>
  </div>
</template>
