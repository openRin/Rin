export interface RoundedRectPathContext {
  moveTo: (x: number, y: number) => void;
  arcTo: (x1: number, y1: number, x2: number, y2: number, radius: number) => void;
  closePath: () => void;
}

export function normalizeRadiusRatio(ratio?: number): number {
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) {
    return 0;
  }
  return Math.min(0.5, ratio);
}

export function traceRoundedRectPath(
  ctx: RoundedRectPathContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const maxRadius = Math.max(0, Math.min(width, height) / 2);
  const r = Number.isFinite(radius) ? Math.max(0, Math.min(maxRadius, radius)) : 0;

  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

export function getCropBaseScale(
  imgWidth: number,
  imgHeight: number,
  stageWidth: number,
  stageHeight: number,
): number {
  return Math.max(stageWidth / (imgWidth || 1), stageHeight / (imgHeight || 1));
}

export function clampCropOffsets(
  imgWidth: number,
  imgHeight: number,
  stageWidth: number,
  stageHeight: number,
  zoom: number,
  x: number,
  y: number,
): { x: number; y: number } {
  const scale = getCropBaseScale(imgWidth, imgHeight, stageWidth, stageHeight) * zoom;
  const drawW = imgWidth * scale;
  const drawH = imgHeight * scale;
  const maxX = Math.max(0, (drawW - stageWidth) / 2);
  const maxY = Math.max(0, (drawH - stageHeight) / 2);
  return {
    x: Math.min(maxX, Math.max(-maxX, x)) || 0,
    y: Math.min(maxY, Math.max(-maxY, y)) || 0,
  };
}

export interface CropStageDrawOptions {
  stageWidth: number;
  stageHeight: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
  shape: "circle" | "rounded";
  aspectRatio: number;
  outputRadiusRatio?: number;
}

export function drawCropStageCanvas(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  options: CropStageDrawOptions,
): void {
  const { stageWidth, stageHeight, zoom, offsetX, offsetY, shape, aspectRatio } = options;
  const radiusRatio = normalizeRadiusRatio(options.outputRadiusRatio);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pxW = stageWidth * dpr;
  const pxH = stageHeight * dpr;
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW;
    canvas.height = pxH;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, stageWidth, stageHeight);

  const scale =
    getCropBaseScale(img.naturalWidth, img.naturalHeight, stageWidth, stageHeight) * zoom;
  const drawW = img.naturalWidth * scale;
  const drawH = img.naturalHeight * scale;
  const dx = (stageWidth - drawW) / 2 + offsetX;
  const dy = (stageHeight - drawH) / 2 + offsetY;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, dx, dy, drawW, drawH);

  ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
  ctx.beginPath();
  ctx.rect(0, 0, stageWidth, stageHeight);
  const isCircle = shape === "circle" && Math.abs(aspectRatio - 1) < 0.05;
  const inset = 4;
  const guideW = stageWidth - inset * 2;
  const guideH = stageHeight - inset * 2;
  const guideRadius = radiusRatio > 0 ? Math.round(Math.min(guideW, guideH) * radiusRatio) : 12;

  if (isCircle) {
    ctx.arc(
      stageWidth / 2,
      stageHeight / 2,
      Math.min(stageWidth, stageHeight) / 2 - 4,
      0,
      Math.PI * 2,
      true,
    );
  } else {
    traceRoundedRectPath(ctx, inset, inset, guideW, guideH, guideRadius);
  }
  ctx.fill("evenodd");

  ctx.strokeStyle = "rgba(255, 255, 255, 0.8)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  if (isCircle) {
    ctx.arc(
      stageWidth / 2,
      stageHeight / 2,
      Math.min(stageWidth, stageHeight) / 2 - 4,
      0,
      Math.PI * 2,
    );
  } else {
    traceRoundedRectPath(ctx, inset, inset, guideW, guideH, guideRadius);
  }
  ctx.stroke();
  ctx.restore();
}

export interface CropExportOptions {
  stageWidth: number;
  stageHeight: number;
  outputWidth: number;
  outputHeight: number;
  zoom: number;
  offsetX: number;
  offsetY: number;
  outputRadiusRatio?: number;
  outputFormat?: "webp" | "png";
}

export async function exportCroppedImageBlob(
  img: HTMLImageElement,
  options: CropExportOptions,
): Promise<Blob> {
  const { stageWidth, stageHeight, outputWidth, outputHeight, zoom, offsetX, offsetY } = options;
  const radiusRatio = normalizeRadiusRatio(options.outputRadiusRatio);
  const out = document.createElement("canvas");
  out.width = outputWidth;
  out.height = outputHeight;
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");

  const ratio = outputWidth / stageWidth;
  const scale =
    getCropBaseScale(img.naturalWidth, img.naturalHeight, stageWidth, stageHeight) * zoom * ratio;
  const drawW = img.naturalWidth * scale;
  const drawH = img.naturalHeight * scale;
  const dx = (outputWidth - drawW) / 2 + offsetX * ratio;
  const dy = (outputHeight - drawH) / 2 + offsetY * ratio;

  ctx.clearRect(0, 0, outputWidth, outputHeight);
  ctx.save();
  if (radiusRatio > 0) {
    ctx.beginPath();
    traceRoundedRectPath(
      ctx,
      0,
      0,
      outputWidth,
      outputHeight,
      Math.min(outputWidth, outputHeight) * radiusRatio,
    );
    ctx.clip();
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();

  const blob =
    options.outputFormat === "png"
      ? await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"))
      : ((await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/webp", 0.88))) ??
        (await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"))));
  if (!blob) throw new Error("Failed to encode cropped image");
  return blob;
}

export async function decodeImageFile(
  file: File,
): Promise<{ img: HTMLImageElement; objectUrl: string }> {
  const objectUrl = URL.createObjectURL(file);
  const img = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("decode failed"));
      img.src = objectUrl;
    });
    return { img, objectUrl };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export type ImageFetchErrorCode = "INVALID_URL" | "FILE_TOO_LARGE" | "CORS_ERROR";

export async function fetchImageFileFromUrl(rawUrl: string, maxSizeBytes: number): Promise<File> {
  const raw = rawUrl.trim();
  const isRelative = raw.startsWith("/") && !raw.startsWith("//");
  let fetchTarget = raw;
  if (!isRelative) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("INVALID_URL");
      }
      fetchTarget = parsed.toString();
    } catch {
      throw new Error("INVALID_URL");
    }
  }

  let res: Response;
  try {
    res = await fetch(fetchTarget, isRelative ? { credentials: "same-origin" } : { mode: "cors" });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
  } catch {
    throw new Error("CORS_ERROR");
  }

  const blob = await res.blob().catch(() => {
    throw new Error("CORS_ERROR");
  });
  if (blob.size > maxSizeBytes) {
    throw new Error("FILE_TOO_LARGE");
  }
  const mime = blob.type?.startsWith("image/") ? blob.type : "image/png";
  return new File([blob], "image.png", { type: mime });
}
