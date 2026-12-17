<script setup lang="ts">
import { FileText, UploadCloud, X } from "lucide-vue-next";
import { ref } from "vue";
import RinButton from "./RinButton.vue";

const props = withDefaults(
  defineProps<{
    variant?: "dropzone" | "button";
    accept?: string;
    multiple?: boolean;
    disabled?: boolean;
    loading?: boolean;
    label?: string;
    hint?: string;
    files?: File[];
  }>(),
  {
    variant: "dropzone",
    multiple: false,
    disabled: false,
    loading: false,
    files: () => [],
  },
);

const emit = defineEmits<{
  select: [files: File[]];
  clear: [];
}>();

const inputRef = ref<HTMLInputElement | null>(null);
const dragging = ref(false);

function openPicker() {
  if (props.disabled || props.loading) return;
  inputRef.value?.click();
}

function emitFiles(list: FileList | null | undefined) {
  if (!list || list.length === 0 || props.disabled || props.loading) return;
  emit("select", Array.from(list));
}

function onInputChange(event: Event) {
  const input = event.target as HTMLInputElement;
  emitFiles(input.files);
  input.value = "";
}

function onDrop(event: DragEvent) {
  dragging.value = false;
  emitFiles(event.dataTransfer?.files);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
</script>

<template>
  <div class="rin-upload-wrap">
    <input
      ref="inputRef"
      type="file"
      class="sr-only"
      :accept="props.accept"
      :multiple="props.multiple"
      :disabled="props.disabled || props.loading"
      @change="onInputChange"
    />

    <div v-if="props.variant === 'button'" class="rin-upload-trigger" @click="openPicker">
      <slot :open="openPicker" :loading="props.loading">
        <RinButton
          type="button"
          variant="secondary"
          size="sm"
          :disabled="props.disabled"
          :loading="props.loading"
        >
          <UploadCloud v-if="!props.loading" :size="14" />
          <span>{{ props.label ?? "Select file" }}</span>
        </RinButton>
      </slot>
    </div>

    <div
      v-else
      role="button"
      tabindex="0"
      class="rin-upload-dropzone"
      :data-dragging="dragging ? 'true' : undefined"
      :data-disabled="props.disabled || props.loading ? 'true' : undefined"
      @click="openPicker"
      @keydown.enter.prevent="openPicker"
      @keydown.space.prevent="openPicker"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <UploadCloud :size="24" class="rin-upload-icon" />
      <span class="rin-upload-label">{{ props.label ?? "Click or drop file here" }}</span>
      <span v-if="props.hint" class="rin-upload-hint">{{ props.hint }}</span>
    </div>

    <div v-if="props.files.length > 0 && props.variant === 'dropzone'" class="rin-upload-files">
      <div v-for="(file, idx) in props.files" :key="`${file.name}-${idx}`" class="rin-upload-chip">
        <FileText :size="13" />
        <span class="rin-upload-chip-name">{{ file.name }}</span>
        <span class="rin-upload-chip-size">{{ formatSize(file.size) }}</span>
      </div>
      <button
        type="button"
        class="rin-upload-clear"
        aria-label="Clear selected files"
        @click.stop="emit('clear')"
      >
        <X :size="13" />
      </button>
    </div>
  </div>
</template>
