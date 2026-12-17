import type { loadTranslator } from "@openrin/i18n/async";
import { createDialog, el, lucideSvg, showToast } from "@openrin/theme-sdk/dom";
import {
  clampCropOffsets,
  decodeImageFile,
  drawCropStageCanvas,
  exportCroppedImageBlob,
} from "@openrin/ui/canvas-crop";
import { ZoomIn } from "lucide";

type Translator = Awaited<ReturnType<typeof loadTranslator>>;

const STAGE_SIZE = 280;
const OUTPUT_SIZE = 256;

export function createFriendAvatarCropper(options: {
  t: Translator;
  onCropped: (source: File, cropped: File) => void;
}) {
  const { t, onCropped } = options;

  let zoom = 1;
  let offsetX = 0;
  let offsetY = 0;
  let sourceObjectUrl = "";
  let sourceImg: HTMLImageElement | null = null;
  let pendingCropFile: File | null = null;
  let pointerActive = false;
  let pointerStartX = 0;
  let pointerStartY = 0;
  let dragOriginX = 0;
  let dragOriginY = 0;
  let decodeSeq = 0;

  const cropCanvas = el("canvas", {
    class: "rin-avatar-crop-canvas",
    style: `width: ${STAGE_SIZE}px; height: ${STAGE_SIZE}px;`,
    onPointerdown: (ev: PointerEvent) => {
      pointerActive = true;
      pointerStartX = ev.clientX;
      pointerStartY = ev.clientY;
      dragOriginX = offsetX;
      dragOriginY = offsetY;
      cropCanvas.setPointerCapture(ev.pointerId);
    },
    onPointermove: (ev: PointerEvent) => {
      if (!pointerActive || !sourceImg) return;
      const clamped = clampCropOffsets(
        sourceImg.naturalWidth,
        sourceImg.naturalHeight,
        STAGE_SIZE,
        STAGE_SIZE,
        zoom,
        dragOriginX + (ev.clientX - pointerStartX),
        dragOriginY + (ev.clientY - pointerStartY),
      );
      offsetX = clamped.x;
      offsetY = clamped.y;
      drawStage();
    },
    onPointerup: () => {
      pointerActive = false;
    },
    onPointercancel: () => {
      pointerActive = false;
    },
  });
  cropCanvas.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      updateZoom(Number((zoom + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)));
    },
    { passive: false },
  );

  const zoomValueEl = el(
    "span",
    {
      class: "rin-text",
      dataset: { size: "xs", tone: "muted" },
      style: "width: 2.5rem; text-align: right;",
    },
    "1.0×",
  );

  const zoomRange = el("input", {
    type: "range",
    min: "1",
    max: "3",
    step: "0.01",
    value: "1",
    "aria-label": t("adminAvatar.zoom"),
    class: "rin-avatar-crop-zoom",
    onInput: () => {
      const val = Number.parseFloat(zoomRange.value);
      updateZoom(Number.isFinite(val) ? val : 1);
    },
  });

  function drawStage() {
    if (!sourceImg) return;
    drawCropStageCanvas(cropCanvas, sourceImg, {
      stageWidth: STAGE_SIZE,
      stageHeight: STAGE_SIZE,
      zoom,
      offsetX,
      offsetY,
      shape: "circle",
      aspectRatio: 1,
    });
  }

  function updateZoom(nextZoom: number) {
    if (!sourceImg) return;
    zoom = Math.min(3, Math.max(1, nextZoom));
    zoomRange.value = String(zoom);
    zoomValueEl.textContent = `${zoom.toFixed(1)}×`;
    const clamped = clampCropOffsets(
      sourceImg.naturalWidth,
      sourceImg.naturalHeight,
      STAGE_SIZE,
      STAGE_SIZE,
      zoom,
      offsetX,
      offsetY,
    );
    offsetX = clamped.x;
    offsetY = clamped.y;
    drawStage();
  }

  function cleanupCropSource() {
    decodeSeq += 1;
    if (sourceObjectUrl) {
      URL.revokeObjectURL(sourceObjectUrl);
      sourceObjectUrl = "";
    }
    sourceImg = null;
    pendingCropFile = null;
  }

  const cropCancelBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "secondary", size: "sm" },
      onClick: () => cropDialog.close(),
    },
    t("common.cancel"),
  );
  const cropConfirmBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "primary", size: "sm" },
      onClick: () => void confirmCrop(),
    },
    t("adminAvatar.confirmCrop"),
  );

  const cropDialog = createDialog({
    title: t("adminAvatar.cropTitle"),
    size: "sm",
    topLayer: true,
    body: el(
      "div",
      { class: "rin-column", dataset: { gap: "4", align: "center" } },
      el(
        "div",
        {
          class: "rin-avatar-crop-stage",
          style: `width: ${STAGE_SIZE}px; height: ${STAGE_SIZE}px;`,
        },
        cropCanvas,
      ),
      el(
        "div",
        { class: "rin-row", dataset: { gap: "3", align: "center" }, style: "width: 100%;" },
        lucideSvg(ZoomIn, 15),
        zoomRange,
        zoomValueEl,
      ),
      el(
        "div",
        { class: "rin-row", dataset: { gap: "2", justify: "end" }, style: "width: 100%;" },
        cropCancelBtn,
        cropConfirmBtn,
      ),
    ),
    onClose: cleanupCropSource,
  });

  async function openWithFile(file: File) {
    cleanupCropSource();
    const seq = ++decodeSeq;
    let decoded: { img: HTMLImageElement; objectUrl: string };
    try {
      decoded = await decodeImageFile(file);
    } catch {
      if (seq === decodeSeq) showToast(t("adminAvatar.invalidType"), "error");
      return;
    }
    if (seq !== decodeSeq) {
      URL.revokeObjectURL(decoded.objectUrl);
      return;
    }

    sourceObjectUrl = decoded.objectUrl;
    sourceImg = decoded.img;
    pendingCropFile = file;
    zoom = 1;
    offsetX = 0;
    offsetY = 0;
    zoomRange.value = "1";
    zoomValueEl.textContent = "1.0×";
    cropDialog.open();
    requestAnimationFrame(drawStage);
  }

  async function confirmCrop() {
    if (!sourceImg || !pendingCropFile) return;
    cropConfirmBtn.disabled = true;
    try {
      const blob = await exportCroppedImageBlob(sourceImg, {
        stageWidth: STAGE_SIZE,
        stageHeight: STAGE_SIZE,
        outputWidth: OUTPUT_SIZE,
        outputHeight: OUTPUT_SIZE,
        zoom,
        offsetX,
        offsetY,
        outputFormat: "webp",
      });
      const ext = blob.type === "image/webp" ? "webp" : "png";
      const baseName = pendingCropFile.name.replace(/\.\w+$/, "") || "avatar";
      const cropped = new File([blob], `${baseName}.${ext}`, { type: blob.type });
      const nextSource = pendingCropFile;
      cropDialog.close();
      onCropped(nextSource, cropped);
    } catch {
      showToast(t("adminAvatar.uploadFailed"), "error");
    } finally {
      cropConfirmBtn.disabled = false;
    }
  }

  return { openWithFile };
}
