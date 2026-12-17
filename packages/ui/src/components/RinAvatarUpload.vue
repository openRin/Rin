<script setup lang="ts">
import { Download, Image as ImageIcon, Upload, X, ZoomIn } from "lucide-vue-next";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { toast } from "../toast.ts";
import { normalizeRadiusRatio, traceRoundedRectPath } from "../utils/canvas-crop.ts";
import RinButton from "./RinButton.vue";
import RinColumn from "./RinColumn.vue";
import RinDialog from "./RinDialog.vue";
import RinImage from "./RinImage.vue";
import RinInput from "./RinInput.vue";
import RinRow from "./RinRow.vue";

export interface RinAvatarUploadLabels {
  chooseFile: string;
  downloadFromUrl: string;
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
  downloading: "下载中...",
  clear: "清除",
  dropHint: "点击或拖拽图片到左侧预览框上传并裁剪，或输入图片链接",
  cropTitle: "裁剪头像",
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

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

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

const isHttpUrl = computed(() => {
  const raw = props.modelValue.trim();
  return /^https?:\/\/.+/i.test(raw) || raw.startsWith("/");
});

const busy = computed(() => downloading.value || uploading.value);

watch(
  () => props.modelValue,
  () => {
    previewFailed.value = false;
  },
);

watch(cropOpen, (isOpen) => {
  if (!isOpen) {
    cleanupSource();
  }
});

watch(
  cropCanvasRef,
  (canvas) => {
    if (canvas && sourceImg) {
      drawCropStage();
    }
  },
  { flush: "post" },
);

onBeforeUnmount(() => {
  cleanupSource();
});

let decodeSeq = 0;

function cleanupSource() {
  decodeSeq += 1;
  if (sourceUrl) {
    URL.revokeObjectURL(sourceUrl);
    sourceUrl = "";
  }
  sourceImg = null;
}

function triggerFilePicker() {
  if (props.disabled || busy.value) return;
  fileInputRef.value?.click();
}

function getBaseScale(img: HTMLImageElement): number {
  return Math.max(
    stageWidth.value / (img.naturalWidth || 1),
    stageHeight.value / (img.naturalHeight || 1),
  );
}

function clampOffsets(img: HTMLImageElement, nextZoom: number, x: number, y: number) {
  const scale = getBaseScale(img) * nextZoom;
  const drawW = img.naturalWidth * scale;
  const drawH = img.naturalHeight * scale;
  const maxX = Math.max(0, (drawW - stageWidth.value) / 2);
  const maxY = Math.max(0, (drawH - stageHeight.value) / 2);
  return {
    x: Math.min(maxX, Math.max(-maxX, x)),
    y: Math.min(maxY, Math.max(-maxY, y)),
  };
}

function drawCropStage() {
  const canvas = cropCanvasRef.value;
  const img = sourceImg;
  if (!canvas || !img) return;

  const sw = stageWidth.value;
  const sh = stageHeight.value;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pxW = sw * dpr;
  const pxH = sh * dpr;
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW;
    canvas.height = pxH;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, sw, sh);

  const scale = getBaseScale(img) * zoom.value;
  const drawW = img.naturalWidth * scale;
  const drawH = img.naturalHeight * scale;
  const dx = (sw - drawW) / 2 + offsetX.value;
  const dy = (sh - drawH) / 2 + offsetY.value;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, dx, dy, drawW, drawH);

  // Subtle crop guide overlay
  ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
  ctx.beginPath();
  ctx.rect(0, 0, sw, sh);
  const isCircle = props.shape === "circle" && Math.abs(props.aspectRatio - 1) < 0.05;
  const inset = 4;
  const guideW = sw - inset * 2;
  const guideH = sh - inset * 2;
  const guideRadius =
    effectiveRadiusRatio.value > 0
      ? Math.round(Math.min(guideW, guideH) * effectiveRadiusRatio.value)
      : 12;

  if (isCircle) {
    ctx.arc(sw / 2, sh / 2, Math.min(sw, sh) / 2 - 4, 0, Math.PI * 2, true);
  } else {
    traceRoundedRectPath(ctx, inset, inset, guideW, guideH, guideRadius);
  }
  ctx.fill("evenodd");

  ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  if (isCircle) {
    ctx.arc(sw / 2, sh / 2, Math.min(sw, sh) / 2 - 4, 0, Math.PI * 2);
  } else {
    traceRoundedRectPath(ctx, inset, inset, guideW, guideH, guideRadius);
  }
  ctx.stroke();
  ctx.restore();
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
      const url = await props.uploadFn(file);
      emit("update:modelValue", url);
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
  const nextUrl = URL.createObjectURL(file);
  const img = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("decode failed"));
      img.src = nextUrl;
    });
  } catch {
    URL.revokeObjectURL(nextUrl);
    if (seq === decodeSeq) {
      toast.error(mergedLabels.value.invalidType);
    }
    return;
  }

  if (seq !== decodeSeq) {
    URL.revokeObjectURL(nextUrl);
    return;
  }

  sourceUrl = nextUrl;
  sourceImg = img;
  zoom.value = 1;
  offsetX.value = 0;
  offsetY.value = 0;
  cropOpen.value = true;
  await nextTick();
  requestAnimationFrame(() => drawCropStage());
}

function handleFileSelect(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file) {
    void openCropperWithFile(file);
  }
}

function handleDrop(ev: DragEvent) {
  dragging.value = false;
  if (props.disabled || busy.value) return;
  const file = ev.dataTransfer?.files?.[0];
  if (file) {
    void openCropperWithFile(file);
  }
}

async function importFromUrl(rawOverride?: string) {
  const raw = (rawOverride ?? props.modelValue).trim();
  const isRelative = raw.startsWith("/") && !raw.startsWith("//");
  let fetchTarget = raw;
  if (!isRelative) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("protocol");
      }
      fetchTarget = parsed.toString();
    } catch {
      toast.error(mergedLabels.value.invalidUrl);
      return;
    }
  }

  downloading.value = true;
  try {
    // Download strictly in the browser — never proxy external URLs through the backend.
    const res = await fetch(
      fetchTarget,
      isRelative ? { credentials: "same-origin" } : { mode: "cors" },
    );
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    if (blob.size > props.maxSizeBytes) {
      toast.error(mergedLabels.value.fileTooLarge);
      return;
    }
    const mime = blob.type?.startsWith("image/") ? blob.type : "image/png";
    const file = new File([blob], "image.png", { type: mime });
    await openCropperWithFile(file);
  } catch {
    toast.error(mergedLabels.value.corsError);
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
  const clamped = clampOffsets(
    sourceImg,
    zoom.value,
    dragOriginX + (ev.clientX - pointerStartX),
    dragOriginY + (ev.clientY - pointerStartY),
  );
  offsetX.value = clamped.x;
  offsetY.value = clamped.y;
  drawCropStage();
}

function handlePointerEnd() {
  pointerActive = false;
}

function handleZoomInput(ev: Event) {
  if (!sourceImg) return;
  const val = Number.parseFloat((ev.target as HTMLInputElement).value);
  zoom.value = Number.isFinite(val) ? Math.min(3, Math.max(1, val)) : 1;
  const clamped = clampOffsets(sourceImg, zoom.value, offsetX.value, offsetY.value);
  offsetX.value = clamped.x;
  offsetY.value = clamped.y;
  drawCropStage();
}

function handleWheel(ev: WheelEvent) {
  if (!sourceImg) return;
  const delta = ev.deltaY < 0 ? 0.1 : -0.1;
  zoom.value = Math.min(3, Math.max(1, Number((zoom.value + delta).toFixed(2))));
  const clamped = clampOffsets(sourceImg, zoom.value, offsetX.value, offsetY.value);
  offsetX.value = clamped.x;
  offsetY.value = clamped.y;
  drawCropStage();
}

async function confirmCrop() {
  const img = sourceImg;
  if (!img || uploading.value) return;

  uploading.value = true;
  try {
    const outW = finalOutWidth.value;
    const outH = finalOutHeight.value;
    const out = document.createElement("canvas");
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");

    const ratio = outW / stageWidth.value;
    const scale = getBaseScale(img) * zoom.value * ratio;
    const drawW = img.naturalWidth * scale;
    const drawH = img.naturalHeight * scale;
    const dx = (outW - drawW) / 2 + offsetX.value * ratio;
    const dy = (outH - drawH) / 2 + offsetY.value * ratio;

    ctx.clearRect(0, 0, outW, outH);
    ctx.save();
    if (effectiveRadiusRatio.value > 0) {
      ctx.beginPath();
      traceRoundedRectPath(
        ctx,
        0,
        0,
        outW,
        outH,
        Math.min(outW, outH) * effectiveRadiusRatio.value,
      );
      ctx.clip();
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, dx, dy, drawW, drawH);
    ctx.restore();

    const blob =
      props.outputFormat === "png"
        ? await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"))
        : ((await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/webp", 0.88))) ??
          (await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"))));
    if (!blob) throw new Error("Failed to encode cropped image");

    const ext = blob.type === "image/webp" ? "webp" : "png";
    const file = new File([blob], `avatar-${Date.now()}.${ext}`, { type: blob.type });
    const url = await props.uploadFn(file);
    emit("update:modelValue", url);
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
        <RinImage
          v-if="modelValue && !previewFailed"
          :src="modelValue"
          size="sm"
          alt=""
          @error="previewFailed = true"
        />
        <ImageIcon v-else :size="22" class="rin-avatar-upload-placeholder" />
        <span class="rin-avatar-upload-overlay" aria-hidden="true">
          <Upload :size="16" />
        </span>
      </button>

      <input
        ref="fileInputRef"
        type="file"
        accept="image/*"
        class="sr-only"
        :disabled="disabled || busy"
        @change="handleFileSelect"
      />

      <RinColumn :gap="2" style="flex: 1 1 14rem; min-width: 0;">
        <RinInput
          :model-value="modelValue"
          :placeholder="placeholder || 'https://...'"
          :disabled="disabled || busy"
          @update:model-value="emit('update:modelValue', $event)"
        />
        <RinRow :gap="2" wrap>
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="disabled || busy"
            @click="triggerFilePicker"
          >
            <Upload :size="14" />
            <span>{{ mergedLabels.chooseFile }}</span>
          </RinButton>
          <RinButton
            v-if="isHttpUrl"
            type="button"
            variant="secondary"
            size="sm"
            :disabled="disabled || busy"
            @click="importFromUrl()"
          >
            <Download :size="14" />
            <span>{{ downloading ? mergedLabels.downloading : mergedLabels.downloadFromUrl }}</span>
          </RinButton>
          <slot
            name="actions"
            :open-url="importFromUrl"
            :busy="busy"
          />
          <RinButton
            v-if="modelValue"
            type="button"
            variant="ghost"
            size="sm"
            :disabled="disabled || busy"
            @click="emit('update:modelValue', '')"
          >
            <X :size="14" />
            <span>{{ mergedLabels.clear }}</span>
          </RinButton>
        </RinRow>
      </RinColumn>
    </div>

    <RinDialog v-model:open="cropOpen" :title="mergedLabels.cropTitle" size="sm" top-layer>
      <RinColumn :gap="4" align="center">
        <div
          class="rin-avatar-crop-stage"
          :style="{ width: `${stageWidth}px`, height: `${stageHeight}px` }"
        >
          <canvas
            ref="cropCanvasRef"
            class="rin-avatar-crop-canvas"
            :style="{ width: `${stageWidth}px`, height: `${stageHeight}px` }"
            @pointerdown="handlePointerDown"
            @pointermove="handlePointerMove"
            @pointerup="handlePointerEnd"
            @pointercancel="handlePointerEnd"
            @wheel.prevent="handleWheel"
          />
        </div>

        <RinRow :gap="3" align="center" style="width: 100%;">
          <ZoomIn :size="15" class="rin-text" data-tone="muted" />
          <input
            type="range"
            min="1"
            max="3"
            step="0.01"
            :value="zoom"
            :aria-label="mergedLabels.zoom"
            class="rin-avatar-crop-zoom"
            @input="handleZoomInput"
          />
          <span class="rin-text" data-size="xs" data-tone="muted" style="width: 2.5rem; text-align: right;">
            {{ zoom.toFixed(1) }}×
          </span>
        </RinRow>

        <RinRow :gap="2" justify="end" style="width: 100%;">
          <RinButton type="button" variant="secondary" size="sm" :disabled="uploading" @click="cropOpen = false">
            {{ mergedLabels.cancel }}
          </RinButton>
          <RinButton type="button" size="sm" :disabled="uploading" @click="confirmCrop">
            {{ uploading ? mergedLabels.uploading : mergedLabels.confirmUpload }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </RinDialog>
  </div>
</template>
