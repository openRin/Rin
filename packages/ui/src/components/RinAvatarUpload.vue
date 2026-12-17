<script setup lang="ts">
import { Crop, Download, Image as ImageIcon, Upload, X, ZoomIn } from "lucide-vue-next";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { toast } from "../toast.ts";
import {
  clampCropOffsets,
  decodeImageFile,
  drawCropStageCanvas,
  exportCroppedImageBlob,
  fetchImageFileFromUrl,
  normalizeRadiusRatio,
} from "../utils/canvas-crop.ts";
import RinButton from "./RinButton.vue";
import RinColumn from "./RinColumn.vue";
import RinDialog from "./RinDialog.vue";
import RinImage from "./RinImage.vue";
import RinInput from "./RinInput.vue";
import RinRow from "./RinRow.vue";

export interface RinAvatarUploadLabels {
  chooseFile: string;
  downloadFromUrl: string;
  cropCurrent: string;
  downloading: string;
  clear: string;
  dropHint: string;
  cropTitle: string;
  zoom: string;
  confirmUpload: string;
  uploading: string;
  cancel: string;
  invalidType: string;
  fileTooLarge: string;
  invalidUrl: string;
  corsError: string;
  uploadFailed: string;
  uploaded: string;
}

const DEFAULT_LABELS: RinAvatarUploadLabels = {
  chooseFile: "选择图片",
  downloadFromUrl: "从 URL 导入",
  cropCurrent: "裁剪",
  downloading: "下载中...",
  clear: "清除",
  dropHint: "点击或拖拽图片到此上传并裁剪",
  cropTitle: "裁剪图片",
  zoom: "缩放",
  confirmUpload: "裁剪并上传",
  uploading: "上传中...",
  cancel: "取消",
  invalidType: "请选择有效的图片文件",
  fileTooLarge: "图片体积超出限制",
  invalidUrl: "请输入有效的 http(s) 图片地址",
  corsError: "浏览器无法直接下载该图片（可能受跨域 CORS 限制），请保存后本地上传",
  uploadFailed: "上传失败",
  uploaded: "图片已上传",
};

const props = withDefaults(
  defineProps<{
    modelValue: string;
    uploadFn: (file: File) => Promise<string>;
    label?: string;
    placeholder?: string;
    shape?: "circle" | "rounded";
    aspectRatio?: number;
    outputWidth?: number;
    outputRadiusRatio?: number;
    outputFormat?: "webp" | "png";
    maxSizeBytes?: number;
    disabled?: boolean;
    labels?: Partial<RinAvatarUploadLabels>;
  }>(),
  {
    shape: "circle",
    aspectRatio: 1,
    outputWidth: 512,
    outputRadiusRatio: 0,
    outputFormat: "webp",
    maxSizeBytes: 10 * 1024 * 1024,
    disabled: false,
  },
);

const emit = defineEmits<{ "update:modelValue": [value: string] }>();

const mergedLabels = computed<RinAvatarUploadLabels>(() => ({
  ...DEFAULT_LABELS,
  ...props.labels,
}));
const fileInputRef = ref<HTMLInputElement | null>(null);
const cropCanvasRef = ref<HTMLCanvasElement | null>(null);
const dragging = ref(false);
const downloading = ref(false);
const uploading = ref(false);
const previewFailed = ref(false);
const cropOpen = ref(false);
const zoom = ref(1);
const offsetX = ref(0);
const offsetY = ref(0);

let sourceUrl = "";
let sourceImg: HTMLImageElement | null = null;
let pointerActive = false;
let pointerStartX = 0;
let pointerStartY = 0;
let dragOriginX = 0;
let dragOriginY = 0;
let decodeSeq = 0;

const stageWidth = computed(() => (props.aspectRatio > 1.1 ? 320 : 280));
const stageHeight = computed(() => Math.max(120, Math.round(stageWidth.value / props.aspectRatio)));
const finalOutWidth = computed(() => props.outputWidth);
const finalOutHeight = computed(() =>
  Math.max(64, Math.round(finalOutWidth.value / props.aspectRatio)),
);
const effectiveRadiusRatio = computed(() => normalizeRadiusRatio(props.outputRadiusRatio));
const dropBoxStyle = computed(() =>
  effectiveRadiusRatio.value > 0
    ? { borderRadius: `${Math.round(effectiveRadiusRatio.value * 100)}%` }
    : undefined,
);
const isExternalUrl = computed(() => /^https?:\/\/.+/i.test(props.modelValue.trim()));
const isRelativeUrl = computed(() => {
  const raw = props.modelValue.trim();
  return raw.startsWith("/") && !raw.startsWith("//");
});
const busy = computed(() => downloading.value || uploading.value);

watch(
  () => props.modelValue,
  () => {
    previewFailed.value = false;
  },
);
watch(cropOpen, (isOpen) => {
  if (!isOpen) cleanupSource();
});
watch(
  cropCanvasRef,
  (canvas) => {
    if (canvas && sourceImg) drawStage();
  },
  { flush: "post" },
);
onBeforeUnmount(() => cleanupSource());

function cleanupSource() {
  decodeSeq += 1;
  if (sourceUrl) {
    URL.revokeObjectURL(sourceUrl);
    sourceUrl = "";
  }
  sourceImg = null;
}

function drawStage() {
  const canvas = cropCanvasRef.value;
  if (!canvas || !sourceImg) return;
  drawCropStageCanvas(canvas, sourceImg, {
    stageWidth: stageWidth.value,
    stageHeight: stageHeight.value,
    zoom: zoom.value,
    offsetX: offsetX.value,
    offsetY: offsetY.value,
    shape: props.shape,
    aspectRatio: props.aspectRatio,
    outputRadiusRatio: effectiveRadiusRatio.value,
  });
}

function triggerFilePicker() {
  if (!props.disabled && !busy.value) fileInputRef.value?.click();
}

async function openCropperWithFile(file: File) {
  if (file.size > props.maxSizeBytes) {
    toast.error(mergedLabels.value.fileTooLarge);
    return;
  }
  if (file.type && !file.type.startsWith("image/")) {
    toast.error(mergedLabels.value.invalidType);
    return;
  }
  if (file.type === "image/svg+xml" && props.outputFormat !== "png") {
    uploading.value = true;
    try {
      emit("update:modelValue", await props.uploadFn(file));
      toast.success(mergedLabels.value.uploaded);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : mergedLabels.value.uploadFailed);
    } finally {
      uploading.value = false;
    }
    return;
  }

  cleanupSource();
  const seq = ++decodeSeq;
  let decoded: { img: HTMLImageElement; objectUrl: string };
  try {
    decoded = await decodeImageFile(file);
  } catch {
    if (seq === decodeSeq) toast.error(mergedLabels.value.invalidType);
    return;
  }
  if (seq !== decodeSeq) {
    URL.revokeObjectURL(decoded.objectUrl);
    return;
  }

  sourceUrl = decoded.objectUrl;
  sourceImg = decoded.img;
  zoom.value = 1;
  offsetX.value = 0;
  offsetY.value = 0;
  cropOpen.value = true;
  await nextTick();
  requestAnimationFrame(drawStage);
}

function handleFileSelect(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file) void openCropperWithFile(file);
}

function handleDrop(ev: DragEvent) {
  dragging.value = false;
  if (props.disabled || busy.value) return;
  const file = ev.dataTransfer?.files?.[0];
  if (file) void openCropperWithFile(file);
}

async function importFromUrl(rawOverride?: string) {
  downloading.value = true;
  try {
    const file = await fetchImageFileFromUrl(rawOverride ?? props.modelValue, props.maxSizeBytes);
    await openCropperWithFile(file);
  } catch (err) {
    const code = err instanceof Error ? err.message : "";
    if (code === "INVALID_URL") toast.error(mergedLabels.value.invalidUrl);
    else if (code === "FILE_TOO_LARGE") toast.error(mergedLabels.value.fileTooLarge);
    else toast.error(mergedLabels.value.corsError);
  } finally {
    downloading.value = false;
  }
}

function handlePointerDown(ev: PointerEvent) {
  const canvas = cropCanvasRef.value;
  if (!canvas) return;
  pointerActive = true;
  pointerStartX = ev.clientX;
  pointerStartY = ev.clientY;
  dragOriginX = offsetX.value;
  dragOriginY = offsetY.value;
  canvas.setPointerCapture(ev.pointerId);
}

function handlePointerMove(ev: PointerEvent) {
  if (!pointerActive || !sourceImg) return;
  const clamped = clampCropOffsets(
    sourceImg.naturalWidth,
    sourceImg.naturalHeight,
    stageWidth.value,
    stageHeight.value,
    zoom.value,
    dragOriginX + (ev.clientX - pointerStartX),
    dragOriginY + (ev.clientY - pointerStartY),
  );
  offsetX.value = clamped.x;
  offsetY.value = clamped.y;
  drawStage();
}

function updateZoom(nextZoom: number) {
  if (!sourceImg) return;
  zoom.value = Math.min(3, Math.max(1, nextZoom));
  const clamped = clampCropOffsets(
    sourceImg.naturalWidth,
    sourceImg.naturalHeight,
    stageWidth.value,
    stageHeight.value,
    zoom.value,
    offsetX.value,
    offsetY.value,
  );
  offsetX.value = clamped.x;
  offsetY.value = clamped.y;
  drawStage();
}

function handleZoomInput(ev: Event) {
  const val = Number.parseFloat((ev.target as HTMLInputElement).value);
  updateZoom(Number.isFinite(val) ? val : 1);
}

function handleWheel(ev: WheelEvent) {
  updateZoom(Number((zoom.value + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)));
}

async function confirmCrop() {
  if (!sourceImg || uploading.value) return;
  uploading.value = true;
  try {
    const blob = await exportCroppedImageBlob(sourceImg, {
      stageWidth: stageWidth.value,
      stageHeight: stageHeight.value,
      outputWidth: finalOutWidth.value,
      outputHeight: finalOutHeight.value,
      zoom: zoom.value,
      offsetX: offsetX.value,
      offsetY: offsetY.value,
      outputRadiusRatio: effectiveRadiusRatio.value,
      outputFormat: props.outputFormat,
    });
    const ext = blob.type === "image/webp" ? "webp" : "png";
    const file = new File([blob], `image-${Date.now()}.${ext}`, { type: blob.type });
    emit("update:modelValue", await props.uploadFn(file));
    cropOpen.value = false;
    toast.success(mergedLabels.value.uploaded);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : mergedLabels.value.uploadFailed);
  } finally {
    uploading.value = false;
  }
}
</script>

<template>
  <div class="rin-field">
    <span v-if="label" class="rin-field-label">{{ label }}</span>
    <div class="rin-avatar-upload">
      <button
        type="button"
        class="rin-avatar-upload-drop"
        :data-shape="shape"
        :data-wide="aspectRatio > 1.2 ? 'true' : undefined"
        :data-dragging="dragging ? 'true' : undefined"
        :style="dropBoxStyle"
        :disabled="disabled || busy"
        :title="mergedLabels.dropHint"
        @click="triggerFilePicker"
        @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false"
        @drop.prevent="handleDrop"
      >
        <RinImage v-if="modelValue && !previewFailed" :src="modelValue" size="sm" alt="" @error="previewFailed = true" />
        <ImageIcon v-else :size="22" class="rin-avatar-upload-placeholder" />
        <span class="rin-avatar-upload-overlay" aria-hidden="true"><Upload :size="16" /></span>
      </button>

      <input ref="fileInputRef" type="file" accept="image/*" class="sr-only" :disabled="disabled || busy" @change="handleFileSelect" />

      <RinColumn :gap="2" style="flex: 1 1 14rem; min-width: 0;">
        <RinInput :model-value="modelValue" :placeholder="placeholder || 'https://...'" :disabled="disabled || busy" @update:model-value="emit('update:modelValue', $event)" />
        <RinRow :gap="2" wrap>
          <RinButton type="button" variant="secondary" size="sm" :disabled="disabled || busy" @click="triggerFilePicker">
            <Upload :size="14" />
            <span>{{ mergedLabels.chooseFile }}</span>
          </RinButton>
          <RinButton v-if="isRelativeUrl || isExternalUrl" type="button" variant="secondary" size="sm" :disabled="disabled || busy" @click="importFromUrl()">
            <Crop v-if="isRelativeUrl" :size="14" />
            <Download v-else :size="14" />
            <span>{{ downloading ? mergedLabels.downloading : isRelativeUrl ? mergedLabels.cropCurrent : mergedLabels.downloadFromUrl }}</span>
          </RinButton>
          <slot name="actions" :open-url="importFromUrl" :busy="busy" />
          <RinButton v-if="modelValue" type="button" variant="ghost" size="sm" :disabled="disabled || busy" @click="emit('update:modelValue', '')">
            <X :size="14" />
            <span>{{ mergedLabels.clear }}</span>
          </RinButton>
        </RinRow>
      </RinColumn>
    </div>

    <RinDialog v-model:open="cropOpen" :title="mergedLabels.cropTitle" size="sm" top-layer>
      <RinColumn :gap="4" align="center">
        <div class="rin-avatar-crop-stage" :style="{ width: `${stageWidth}px`, height: `${stageHeight}px` }">
          <canvas
            ref="cropCanvasRef"
            class="rin-avatar-crop-canvas"
            :style="{ width: `${stageWidth}px`, height: `${stageHeight}px` }"
            @pointerdown="handlePointerDown"
            @pointermove="handlePointerMove"
            @pointerup="pointerActive = false"
            @pointercancel="pointerActive = false"
            @wheel.prevent="handleWheel"
          />
        </div>
        <RinRow :gap="3" align="center" style="width: 100%;">
          <ZoomIn :size="15" class="rin-text" data-tone="muted" />
          <input type="range" min="1" max="3" step="0.01" :value="zoom" :aria-label="mergedLabels.zoom" class="rin-avatar-crop-zoom" @input="handleZoomInput" />
          <span class="rin-text" data-size="xs" data-tone="muted" style="width: 2.5rem; text-align: right;">{{ zoom.toFixed(1) }}×</span>
        </RinRow>
        <RinRow :gap="2" justify="end" style="width: 100%;">
          <RinButton type="button" variant="secondary" size="sm" :disabled="uploading" @click="cropOpen = false">{{ mergedLabels.cancel }}</RinButton>
          <RinButton type="button" size="sm" :disabled="uploading" @click="confirmCrop">{{ uploading ? mergedLabels.uploading : mergedLabels.confirmUpload }}</RinButton>
        </RinRow>
      </RinColumn>
    </RinDialog>
  </div>
</template>
