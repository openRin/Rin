import {
  isCompressibleImageMime,
  type MediaVariantPreset,
  selectTargetPresetsForDimensions,
} from "@openrin/contracts";

export interface GeneratedMediaVariant {
  preset: MediaVariantPreset;
  width: number;
  height: number;
  file: File;
}

export interface CompressedMediaResult {
  width: number;
  height: number;
  variants: GeneratedMediaVariant[];
  detectedMimeType?: string;
}

async function decodeImageFromBlob(blob: Blob): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
      cleanup: () => bitmap.close(),
    };
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Image decode failed"));
      img.src = objectUrl;
    });
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

async function isGifBlob(blob: Blob): Promise<boolean> {
  if (blob.size < 6) {
    return false;
  }
  const header = new Uint8Array(await blob.slice(0, 6).arrayBuffer());
  return (
    header[0] === 0x47 &&
    header[1] === 0x49 &&
    header[2] === 0x46 &&
    header[3] === 0x38 &&
    (header[4] === 0x37 || header[4] === 0x39) &&
    header[5] === 0x61
  );
}

export async function compressBlobToVariants(blob: Blob): Promise<CompressedMediaResult | null> {
  if (typeof document === "undefined") {
    return null;
  }
  const baseType = blob.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    baseType &&
    !isCompressibleImageMime(baseType) &&
    baseType !== "application/octet-stream" &&
    baseType !== "binary/octet-stream"
  ) {
    return null;
  }
  if (await isGifBlob(blob)) {
    if (
      !baseType ||
      baseType === "application/octet-stream" ||
      baseType === "binary/octet-stream"
    ) {
      return { width: 0, height: 0, variants: [], detectedMimeType: "image/gif" };
    }
    return null;
  }

  const decoded = await decodeImageFromBlob(blob);
  try {
    const origW = decoded.width;
    const origH = decoded.height;
    if (origW <= 0 || origH <= 0) {
      return null;
    }

    const targetSpecs = selectTargetPresetsForDimensions(origW);
    const variants: GeneratedMediaVariant[] = [];

    for (const spec of targetSpecs) {
      const targetW = spec.targetWidth;
      const targetH = Math.max(1, Math.round((origH * targetW) / origW));
      const canvas = document.createElement("canvas");
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      decoded.draw(ctx, targetW, targetH);

      const webpBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/webp", spec.quality / 100),
      );
      if (!webpBlob) continue;
      // Skip non-downscaled variants if compression saves less than 5%
      if (targetW >= origW && webpBlob.size >= blob.size * 0.95) {
        continue;
      }

      variants.push({
        preset: spec.preset,
        width: targetW,
        height: targetH,
        file: new File([webpBlob], `${spec.preset}.webp`, { type: "image/webp" }),
      });
    }

    return { width: origW, height: origH, variants };
  } finally {
    decoded.cleanup();
  }
}

export async function compressUrlToVariants(url: string): Promise<CompressedMediaResult | null> {
  const isRelative = url.startsWith("/") && !url.startsWith("//");
  const res = await fetch(url, isRelative ? { credentials: "same-origin" } : { mode: "cors" });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const blob = await res.blob();
  return compressBlobToVariants(blob);
}
