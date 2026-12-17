import type { loadTranslator } from "@openrin/i18n/async";

type Translator = Awaited<ReturnType<typeof loadTranslator>>;

import { createDialog, el, lucideSvg, showToast } from "@openrin/theme-sdk/dom";
import {
  clampCropOffsets,
  decodeImageFile,
  drawCropStageCanvas,
  exportCroppedImageBlob,
  fetchImageFileFromUrl,
} from "@openrin/ui/canvas-crop";
import { Crop, Download, Image as ImageIcon, Upload, X, ZoomIn } from "lucide";

const STAGE_SIZE = 280;
const OUTPUT_SIZE = 256;
const MAX_SIZE_BYTES = 10 * 1024 * 1024;

export interface FriendAvatarUploadHandle {
  element: HTMLElement;
  getStagedFile: () => File | null;
  getUrl: () => string;
  reset: () => void;
}

export function createFriendAvatarUpload(options: {
  t: Translator;
  getAlt: () => string;
}): FriendAvatarUploadHandle {
  const { t, getAlt } = options;

  let stagedSourceFile: File | null = null;
  let stagedCroppedFile: File | null = null;
  let stagedPreviewUrl = "";
  let downloading = false;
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

  const urlInput = el("input", {
    type: "url",
    class: "rin-input",
    placeholder: "https://example.com/avatar.png",
    onInput: () => {
      if (stagedCroppedFile || stagedSourceFile) {
        clearStaged();
      }
      renderState();
    },
  });

  const fileInput = el("input", {
    type: "file",
    accept: "image/*",
    hidden: true,
    onChange: () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (file) void openCropperWithFile(file);
    },
  });

  const dropButton = el("button", {
    type: "button",
    class: "rin-avatar-upload-drop",
    dataset: { shape: "circle" },
    title: t("adminAvatar.dropHint"),
    onClick: () => fileInput.click(),
    onDragover: (e: DragEvent) => {
      e.preventDefault();
      dropButton.dataset.dragging = "true";
    },
    onDragleave: (e: DragEvent) => {
      e.preventDefault();
      delete dropButton.dataset.dragging;
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      delete dropButton.dataset.dragging;
      const file = e.dataTransfer?.files?.[0];
      if (file) void openCropperWithFile(file);
    },
  });

  const chooseBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "secondary", size: "sm" },
      onClick: () => fileInput.click(),
    },
    lucideSvg(Upload, 14),
    el("span", null, t("adminAvatar.chooseFile")),
  );

  const importOrCropIcon = el("span", { style: "display: inline-flex;" });
  const importOrCropLabel = el("span");
  const importOrCropBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "secondary", size: "sm" },
      onClick: () => {
        if (stagedSourceFile) {
          void openCropperWithFile(stagedSourceFile);
        } else {
          void importFromUrl();
        }
      },
    },
    importOrCropIcon,
    importOrCropLabel,
  );

  const clearBtn = el(
    "button",
    {
      type: "button",
      class: "rin-button",
      dataset: { variant: "ghost", size: "sm" },
      onClick: () => {
        clearStaged();
        urlInput.value = "";
        renderState();
      },
    },
    lucideSvg(X, 14),
    el("span", null, t("adminAvatar.clear")),
  );

  const stagedHint = el(
    "span",
    { class: "rin-text", dataset: { size: "xs", tone: "muted" }, hidden: true },
    t("friends.avatarStaged"),
  );

  function clearStaged() {
    if (stagedPreviewUrl) {
      URL.revokeObjectURL(stagedPreviewUrl);
      stagedPreviewUrl = "";
    }
    stagedSourceFile = null;
    stagedCroppedFile = null;
  }

  function renderState() {
    const rawUrl = urlInput.value.trim();
    const previewSrc = stagedPreviewUrl || rawUrl;
    const overlay = el(
      "span",
      { class: "rin-avatar-upload-overlay", "aria-hidden": "true" },
      lucideSvg(Upload, 16),
    );

    if (previewSrc) {
      const img = el("img", {
        src: previewSrc,
        alt: getAlt() || "Avatar",
        onError: () => {
          dropButton.replaceChildren(lucideSvg(ImageIcon, 22), overlay);
        },
      });
      dropButton.replaceChildren(img, overlay);
    } else {
      dropButton.replaceChildren(lucideSvg(ImageIcon, 22), overlay);
    }

    const isHttp = /^https?:\/\/.+/i.test(rawUrl);
    if (stagedSourceFile) {
      importOrCropBtn.hidden = false;
      importOrCropIcon.replaceChildren(lucideSvg(Crop, 14));
      importOrCropLabel.textContent = t("adminAvatar.cropCurrent");
    } else if (isHttp) {
      importOrCropBtn.hidden = false;
      importOrCropIcon.replaceChildren(lucideSvg(Download, 14));
      importOrCropLabel.textContent = downloading
        ? t("adminAvatar.downloading")
        : t("adminAvatar.downloadFromUrl");
    } else {
      importOrCropBtn.hidden = true;
    }

    importOrCropBtn.disabled = downloading;
    chooseBtn.disabled = downloading;
    clearBtn.hidden = !stagedCroppedFile && !rawUrl;
    stagedHint.hidden = !stagedCroppedFile;
  }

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

  async function openCropperWithFile(file: File) {
    if (file.size > MAX_SIZE_BYTES) {
      showToast(t("adminAvatar.fileTooLarge"), "error");
      return;
    }
    if (file.type && !file.type.startsWith("image/")) {
      showToast(t("adminAvatar.invalidType"), "error");
      return;
    }
    if (file.type === "image/svg+xml") {
      clearStaged();
      stagedSourceFile = file;
      stagedCroppedFile = file;
      stagedPreviewUrl = URL.createObjectURL(file);
      urlInput.value = "";
      renderState();
      showToast(t("friends.avatarStaged"), "info");
      return;
    }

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

  async function importFromUrl() {
    downloading = true;
    renderState();
    try {
      const file = await fetchImageFileFromUrl(urlInput.value, MAX_SIZE_BYTES);
      await openCropperWithFile(file);
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      if (code === "INVALID_URL") showToast(t("adminAvatar.invalidUrl"), "error");
      else if (code === "FILE_TOO_LARGE") showToast(t("adminAvatar.fileTooLarge"), "error");
      else showToast(t("adminAvatar.corsError"), "error");
    } finally {
      downloading = false;
      renderState();
    }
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
      clearStaged();
      stagedSourceFile = nextSource;
      stagedCroppedFile = cropped;
      stagedPreviewUrl = URL.createObjectURL(cropped);
      urlInput.value = "";
      cropDialog.close();
      renderState();
      showToast(t("friends.avatarStaged"), "info");
    } catch {
      showToast(t("adminAvatar.uploadFailed"), "error");
    } finally {
      cropConfirmBtn.disabled = false;
    }
  }

  renderState();

  const element = el(
    "div",
    { class: "rin-field" },
    el("span", { class: "rin-field-label" }, t("friends.avatarUrlLabel")),
    el(
      "div",
      { class: "rin-avatar-upload" },
      dropButton,
      fileInput,
      el(
        "div",
        { class: "rin-column", dataset: { gap: "2" }, style: "flex: 1 1 14rem; min-width: 0;" },
        urlInput,
        el(
          "div",
          { class: "rin-row", dataset: { gap: "2", wrap: "true" } },
          chooseBtn,
          importOrCropBtn,
          clearBtn,
        ),
        stagedHint,
      ),
    ),
  );

  return {
    element,
    getStagedFile: () => stagedCroppedFile,
    getUrl: () => urlInput.value.trim(),
    reset: () => {
      clearStaged();
      urlInput.value = "";
      renderState();
    },
  };
}
