export type MediaVariantPreset = "sm" | "md" | "lg";
export type ImageDisplaySize = "xs" | "sm" | "md" | "lg" | "full" | number;

export interface MediaVariantPresetSpec {
  preset: MediaVariantPreset;
  maxWidth: number;
  quality: number;
}

export const MEDIA_VARIANT_PRESETS: readonly MediaVariantPresetSpec[] = [
  { preset: "sm", maxWidth: 320, quality: 80 },
  { preset: "md", maxWidth: 768, quality: 82 },
  { preset: "lg", maxWidth: 1440, quality: 84 },
] as const;

export const MIN_THUMBNAIL_SOURCE_WIDTH = MEDIA_VARIANT_PRESETS[0]!.maxWidth;

export interface MediaVariantDTO {
  id: number;
  assetId: number;
  preset: MediaVariantPreset;
  width: number;
  height: number;
  key: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export type BatchMediaCompressMode = "queue" | "async" | "browser";

export interface BatchMediaCompressJobStatus {
  id: string;
  mode: BatchMediaCompressMode;
  status: "running" | "completed" | "failed";
  total: number;
  completed: number;
  skipped: number;
  failed: number;
  generatedVariants: number;
  savedBytes: number;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  lastError?: string;
}

export interface BatchMediaCompressResponse {
  ok: boolean;
  mode: BatchMediaCompressMode;
  jobId: string;
  totalAssets: number;
  pendingAssetIds?: number[];
}

export interface BatchMediaCompressStatusResponse {
  job: BatchMediaCompressJobStatus | null;
  imagesBound: boolean;
  queueBound: boolean;
}

const COMPRESSIBLE_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const ANIMATED_IMAGE_MIMES = new Set(["image/gif"]);

export interface ImageCompressionCapabilities {
  allowAnimated?: boolean;
}

export function isCompressibleImageMime(
  mimeType: string,
  options?: ImageCompressionCapabilities,
): boolean {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (COMPRESSIBLE_IMAGE_MIMES.has(base)) {
    return true;
  }
  return Boolean(options?.allowAnimated && ANIMATED_IMAGE_MIMES.has(base));
}

export function needsThumbnailGeneration(
  asset: {
    mimeType: string;
    width?: number | null;
    variantCount?: number;
    variants?: readonly unknown[];
  },
  options?: ImageCompressionCapabilities,
): boolean {
  const existing = asset.variantCount ?? asset.variants?.length ?? 0;
  if (existing > 0) {
    return false;
  }
  const baseMime = asset.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const isCandidateMime =
    isCompressibleImageMime(baseMime, options) ||
    baseMime === "" ||
    baseMime === "application/octet-stream" ||
    baseMime === "binary/octet-stream";
  if (!isCandidateMime) {
    return false;
  }
  if (
    typeof asset.width === "number" &&
    asset.width > 0 &&
    asset.width <= MIN_THUMBNAIL_SOURCE_WIDTH
  ) {
    return false;
  }
  return true;
}

export function buildVariantStorageKey(originalKey: string, preset: MediaVariantPreset): string {
  const cleanKey = originalKey.replace(/^\/+/, "");
  return `_variants/${cleanKey}/${preset}.webp`;
}

export function pickPresetForWidth(width: number): MediaVariantPreset {
  if (width <= 320) return "sm";
  if (width <= 768) return "md";
  return "lg";
}

export function getFallbackPresetsForWidth(width: number): readonly MediaVariantPreset[] {
  if (width <= 320) return ["sm"];
  if (width <= 768) return ["md", "sm"];
  return ["lg", "md", "sm"];
}

export function selectTargetPresetsForDimensions(
  origWidth: number,
): Array<MediaVariantPresetSpec & { targetWidth: number }> {
  if (!Number.isFinite(origWidth) || origWidth <= 0) {
    return [];
  }
  const result: Array<MediaVariantPresetSpec & { targetWidth: number }> = [];
  for (const spec of MEDIA_VARIANT_PRESETS) {
    if (spec.preset === "sm" && origWidth > 0) {
      result.push({ ...spec, targetWidth: Math.min(origWidth, spec.maxWidth) });
    } else if (spec.preset === "md" && origWidth > 320) {
      result.push({ ...spec, targetWidth: Math.min(origWidth, spec.maxWidth) });
    } else if (spec.preset === "lg" && origWidth > 768) {
      result.push({ ...spec, targetWidth: Math.min(origWidth, spec.maxWidth) });
    }
  }
  return result;
}

export function isTransformableBlobUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (!(trimmed.startsWith("/blob/") || /^https?:\/\/[^/]+\/blob\//i.test(trimmed))) {
    return false;
  }
  const [pathPart, queryPart = ""] = trimmed.split("?");
  if (!pathPart) return false;
  const lowerPath = pathPart.toLowerCase();
  if (lowerPath.endsWith(".svg") || lowerPath.includes("/_variants/")) {
    return false;
  }
  if (queryPart) {
    const sp = new URLSearchParams(queryPart);
    if (sp.has("w") || sp.has("width")) {
      return false;
    }
  }
  return true;
}

function resolveTargetWidth(size: ImageDisplaySize | undefined): number {
  if (typeof size === "number" && Number.isFinite(size) && size > 0) {
    return size;
  }
  switch (size) {
    case "xs":
      return 160;
    case "sm":
      return 320;
    case "lg":
      return 1440;
    default:
      return 768;
  }
}

function appendWidthParam(url: string, width: number): string {
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}w=${width}`;
}

export function resolveImageSource(
  src: string,
  options?: { size?: ImageDisplaySize; variants?: readonly MediaVariantDTO[] },
): { src: string; srcset?: string; originalSrc: string } {
  const trimmed = src.trim();
  if (!trimmed || options?.size === "full") {
    return { src: trimmed || src, originalSrc: trimmed || src };
  }

  const targetWidth = resolveTargetWidth(options?.size);
  const variants = options?.variants;

  if (variants && variants.length > 0) {
    const sorted = [...variants].sort((a, b) => a.width - b.width);
    const chosen = sorted.find((v) => v.width >= targetWidth) ?? sorted[sorted.length - 1]!;
    const srcset = sorted.map((v) => `${v.url} ${v.width}w`).join(", ");
    return {
      src: chosen.url,
      srcset,
      originalSrc: trimmed,
    };
  }

  if (isTransformableBlobUrl(trimmed)) {
    const preset = pickPresetForWidth(targetWidth);
    const presetWidth = MEDIA_VARIANT_PRESETS.find((p) => p.preset === preset)?.maxWidth ?? 768;
    const resolvedUrl = appendWidthParam(trimmed, presetWidth);

    let srcset: string | undefined;
    if (options?.size === "xs" || targetWidth <= 160) {
      srcset = undefined;
    } else if (preset === "sm") {
      srcset = `${appendWidthParam(trimmed, 320)} 320w, ${appendWidthParam(trimmed, 768)} 768w`;
    } else if (preset === "md") {
      srcset = `${appendWidthParam(trimmed, 320)} 320w, ${appendWidthParam(trimmed, 768)} 768w, ${appendWidthParam(trimmed, 1440)} 1440w`;
    } else {
      srcset = `${appendWidthParam(trimmed, 768)} 768w, ${appendWidthParam(trimmed, 1440)} 1440w`;
    }

    return {
      src: resolvedUrl,
      ...(srcset ? { srcset } : {}),
      originalSrc: trimmed,
    };
  }

  return { src: trimmed, originalSrc: trimmed };
}

export type MediaVariantsLookup =
  | ReadonlyMap<string, readonly MediaVariantDTO[]>
  | Readonly<Record<string, readonly MediaVariantDTO[]>>;

function decodeBasicHtmlEntities(val: string): string {
  return val
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function extractBlobPathname(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/blob/")) {
    return trimmed.split(/[?#]/)[0] ?? null;
  }
  const match = trimmed.match(/^https?:\/\/[^/]+(\/blob\/[^?#]*)/i);
  return match?.[1] ?? null;
}

function readLookupEntry(
  lookup: MediaVariantsLookup,
  key: string,
): readonly MediaVariantDTO[] | undefined {
  if (typeof (lookup as ReadonlyMap<string, readonly MediaVariantDTO[]>).get === "function") {
    return (lookup as ReadonlyMap<string, readonly MediaVariantDTO[]>).get(key);
  }
  return (lookup as Readonly<Record<string, readonly MediaVariantDTO[]>>)[key];
}

export function lookupVariantsForUrl(
  url: string,
  lookup?: MediaVariantsLookup,
): readonly MediaVariantDTO[] | undefined {
  if (!lookup) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;

  const candidates = new Set<string>([trimmed]);
  const withoutQuery = trimmed.split(/[?#]/)[0];
  if (withoutQuery) {
    candidates.add(withoutQuery);
  }
  const blobPathname = extractBlobPathname(trimmed);
  if (blobPathname) {
    candidates.add(blobPathname);
  }

  for (const key of candidates) {
    const found = readLookupEntry(lookup, key);
    if (found && found.length > 0) {
      return found;
    }
  }
  return undefined;
}

export function buildMediaVariantsLookup(
  entries: Iterable<{ url: string; variants?: readonly MediaVariantDTO[] }>,
): Map<string, readonly MediaVariantDTO[]> {
  const map = new Map<string, readonly MediaVariantDTO[]>();
  for (const entry of entries) {
    const variants = entry.variants;
    if (!variants || variants.length === 0) continue;
    const trimmed = entry.url.trim();
    if (!trimmed) continue;
    map.set(trimmed, variants);
    const blobPath = extractBlobPathname(trimmed);
    if (blobPath && !map.has(blobPath)) {
      map.set(blobPath, variants);
    }
  }
  return map;
}

function escapeHtmlAttr(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function rewriteResponsiveImagesInHtml(
  html: string,
  size: ImageDisplaySize = "lg",
  variantsLookup?: MediaVariantsLookup,
): string {
  if (!html?.includes("<img")) {
    return html;
  }

  const defaultSizes =
    size === "md" ? "(max-width: 768px) 100vw, 768px" : "(max-width: 768px) 100vw, 820px";

  return html.replace(/<img\b([^>]*)>/gi, (fullTag, rawAttrs: string) => {
    if (/\bdata-rin-original-src\s*=/i.test(rawAttrs)) {
      return fullTag;
    }

    const srcMatch = rawAttrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const rawSrc = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? "";
    const decodedSrc = decodeBasicHtmlEntities(rawSrc);
    if (!decodedSrc) {
      return fullTag;
    }

    const matchedVariants = lookupVariantsForUrl(decodedSrc, variantsLookup);
    const resolved =
      matchedVariants && matchedVariants.length > 0
        ? resolveImageSource(decodedSrc, { size, variants: matchedVariants })
        : isTransformableBlobUrl(decodedSrc)
          ? resolveImageSource(decodedSrc, { size })
          : null;

    if (!resolved || (resolved.src === resolved.originalSrc && !resolved.srcset)) {
      return fullTag;
    }

    const hasSrcset = /\bsrcset\s*=/i.test(rawAttrs);
    const hasSizes = /\bsizes\s*=/i.test(rawAttrs);
    const hasLoading = /\bloading\s*=/i.test(rawAttrs);
    const hasDecoding = /\bdecoding\s*=/i.test(rawAttrs);

    let updatedAttrs = rawAttrs.replace(
      /\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
      `src="${escapeHtmlAttr(resolved.src)}"`,
    );

    const extra: string[] = [`data-rin-original-src="${escapeHtmlAttr(resolved.originalSrc)}"`];
    if (resolved.srcset && !hasSrcset) {
      extra.push(`srcset="${escapeHtmlAttr(resolved.srcset)}"`);
      if (!hasSizes) {
        extra.push(`sizes="${defaultSizes}"`);
      }
    }
    if (!hasLoading) {
      extra.push('loading="lazy"');
    }
    if (!hasDecoding) {
      extra.push('decoding="async"');
    }

    updatedAttrs = `${updatedAttrs.trimEnd()} ${extra.join(" ")}`;
    return `<img ${updatedAttrs.trimStart()}>`;
  });
}
