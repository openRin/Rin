import type { CommentImageUploadInput } from "@openrin/blog-core/contracts";
import type { TranslateFn } from "@openrin/i18n/async";
import { el, lucideSvg, showToast } from "@openrin/ui/dom";
import { ImagePlus, X } from "lucide";

const ALLOWED_MIMES = new Set(["image/webp", "image/jpeg", "image/jpg", "image/png", "image/gif"]);
const MAX_RAW_INPUT_BYTES = 15 * 1024 * 1024;
const MAX_EDGE_PX = 1600;
const MIN_EDGE_PX = 480;
const QUALITY_STEPS = [0.82, 0.72, 0.6, 0.48, 0.36] as const;

export interface PendingCommentImage {
  dataUrl: string;
  sizeBytes: number;
  width: number;
  height: number;
}

export interface CommentImagePickerOptions {
  editor: HTMLTextAreaElement;
  maxCount: number;
  maxSizeKb: number;
  t: TranslateFn;
  onChange?: () => void;
}

export interface CommentImagePickerHandle {
  readonly element: HTMLElement;
  getPayload: () => CommentImageUploadInput[];
  getPreviewUrls: () => string[];
  snapshot: () => PendingCommentImage[];
  restore: (next: readonly PendingCommentImage[]) => void;
  isProcessing: () => boolean;
  clear: () => void;
}

function formatSizeKb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma === -1) return 0;
  const b64 = dataUrl.slice(comma + 1);
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Failed to read image"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read image"));
    reader.readAsDataURL(blob);
  });
}

async function decodeImageSource(
  file: Blob,
): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      close: () => bitmap.close?.(),
    };
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = () => reject(new Error("Invalid image"));
      node.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      close: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

async function encodeCanvas(
  source: CanvasImageSource,
  width: number,
  height: number,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    if (mimeType === "image/jpeg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(source, 0, 0, width, height);
    return canvas.convertToBlob({ type: mimeType, quality });
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  if (mimeType === "image/jpeg") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(source, 0, 0, width, height);
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mimeType, quality));
}

export async function compressCommentImageFile(
  file: File,
  maxBytes: number,
): Promise<PendingCommentImage> {
  const mime = (file.type || "").toLowerCase();
  if (!ALLOWED_MIMES.has(mime)) throw new Error("UNSUPPORTED_TYPE");
  if (file.size <= 0 || file.size > MAX_RAW_INPUT_BYTES) throw new Error("RAW_TOO_LARGE");

  const decoded = await decodeImageSource(file);
  try {
    const origW = Math.max(1, decoded.width);
    const origH = Math.max(1, decoded.height);

    // Keep small allowed raster images (including animated GIFs) as-is.
    if (file.size <= maxBytes) {
      const dataUrl = await readBlobAsDataUrl(file);
      return { dataUrl, sizeBytes: file.size, width: origW, height: origH };
    }
    if (mime === "image/gif") throw new Error("SIZE_EXCEEDED");

    const baseScale = Math.min(1, MAX_EDGE_PX / Math.max(origW, origH));
    let targetW = Math.max(1, Math.round(origW * baseScale));
    let targetH = Math.max(1, Math.round(origH * baseScale));

    for (let pass = 0; pass < 4; pass += 1) {
      for (const outputMime of ["image/webp", "image/jpeg"] as const) {
        for (const quality of QUALITY_STEPS) {
          const blob = await encodeCanvas(decoded.source, targetW, targetH, outputMime, quality);
          if (!blob || blob.type.toLowerCase() !== outputMime) continue;
          if (blob.size <= maxBytes) {
            const dataUrl = await readBlobAsDataUrl(blob);
            return {
              dataUrl,
              sizeBytes: estimateDataUrlBytes(dataUrl) || blob.size,
              width: targetW,
              height: targetH,
            };
          }
        }
      }
      if (Math.max(targetW, targetH) <= MIN_EDGE_PX) break;
      targetW = Math.max(1, Math.round(targetW * 0.72));
      targetH = Math.max(1, Math.round(targetH * 0.72));
    }
    throw new Error("SIZE_EXCEEDED");
  } finally {
    decoded.close();
  }
}

export function createCommentImagePicker(
  options: CommentImagePickerOptions,
): CommentImagePickerHandle {
  const { editor, maxCount, maxSizeKb, t, onChange } = options;
  const maxBytes = maxSizeKb * 1024;
  const items: PendingCommentImage[] = [];
  let processingCount = 0;
  let generation = 0;

  const fileInput = el("input", {
    type: "file",
    accept: "image/webp,image/jpeg,image/png,image/gif",
    multiple: maxCount > 1,
    hidden: true,
  });
  const btnLabel = el("span", null, t("comments.addImage"));
  const addBtn = el(
    "button",
    { type: "button", class: "rin-comment-upload-btn" },
    lucideSvg(ImagePlus, 14),
    btnLabel,
  );
  const hint = el(
    "span",
    { class: "rin-text rin-comment-upload-hint", dataset: { size: "xs", tone: "muted" } },
    t("comments.imageHint", { maxCount, maxSizeKb }),
  );
  const listEl = el("div", { class: "rin-comment-upload-list", hidden: true });
  const toolbar = el("div", { class: "rin-comment-upload-bar" }, fileInput, addBtn, hint);
  const root = el("div", { class: "rin-comment-upload" }, toolbar, listEl);

  function render() {
    const busy = processingCount > 0;
    addBtn.disabled = busy || items.length >= maxCount;
    btnLabel.textContent = busy ? t("comments.imageCompressing") : t("comments.addImage");
    listEl.hidden = items.length === 0;
    listEl.replaceChildren(
      ...items.map((item, idx) => {
        const removeBtn = el(
          "button",
          {
            type: "button",
            class: "rin-comment-upload-remove",
            "aria-label": t("comments.removeImage"),
          },
          lucideSvg(X, 12),
        );
        removeBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          items.splice(idx, 1);
          render();
          const buttons = listEl.querySelectorAll<HTMLButtonElement>(".rin-comment-upload-remove");
          const focusTarget = buttons[Math.min(idx, buttons.length - 1)] ?? addBtn;
          focusTarget.focus?.();
          onChange?.();
        });
        return el(
          "div",
          { class: "rin-comment-upload-item" },
          el("img", {
            src: item.dataUrl,
            alt: t("comments.imageAlt", { index: idx + 1 }),
            class: "rin-comment-upload-thumb",
          }),
          el("span", { class: "rin-comment-upload-size" }, formatSizeKb(item.sizeBytes)),
          removeBtn,
        );
      }),
    );
  }

  async function addFiles(files: readonly File[]) {
    if (files.length === 0) return;
    const remaining = maxCount - items.length - processingCount;
    if (remaining <= 0) {
      showToast(t("comments.imageLimitReached", { maxCount }), "error");
      return;
    }
    const runGeneration = generation;
    const queue = files.slice(0, remaining);
    if (files.length > remaining) showToast(t("comments.imageLimitReached", { maxCount }), "error");
    processingCount += queue.length;
    render();
    onChange?.();
    try {
      for (const file of queue) {
        if (runGeneration !== generation) return;
        try {
          const compressed = await compressCommentImageFile(file, maxBytes);
          if (runGeneration !== generation) return;
          if (items.length < maxCount) {
            items.push(compressed);
          }
        } catch (err) {
          if (runGeneration !== generation) return;
          const code = err instanceof Error ? err.message : "";
          const msg =
            code === "UNSUPPORTED_TYPE"
              ? t("comments.imageUnsupportedType")
              : t("comments.imageCompressFailed", { maxSizeKb });
          showToast(msg, "error");
        } finally {
          if (runGeneration === generation) {
            processingCount = Math.max(0, processingCount - 1);
            render();
            onChange?.();
          }
        }
      }
    } finally {
      if (runGeneration === generation) {
        fileInput.value = "";
      }
    }
  }

  addBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const files = Array.from(fileInput.files ?? []);
    void addFiles(files);
  });
  editor.addEventListener("paste", (event) => {
    const clipboardItems = Array.from(event.clipboardData?.items ?? []);
    const imageFiles = clipboardItems
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (imageFiles.length === 0) return;
    event.preventDefault();
    void addFiles(imageFiles);
  });
  editor.addEventListener("dragover", (event) => {
    if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
  });
  editor.addEventListener("drop", (event) => {
    const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  });

  render();

  return {
    element: root,
    getPayload: () =>
      items.map((item) => ({
        dataUrl: item.dataUrl,
        width: item.width,
        height: item.height,
      })),
    getPreviewUrls: () => items.map((item) => item.dataUrl),
    snapshot: () => items.slice(),
    restore: (next) => {
      generation += 1;
      processingCount = 0;
      items.length = 0;
      items.push(...next.slice(0, maxCount));
      fileInput.value = "";
      render();
    },
    isProcessing: () => processingCount > 0,
    clear: () => {
      generation += 1;
      processingCount = 0;
      items.length = 0;
      fileInput.value = "";
      render();
    },
  };
}
