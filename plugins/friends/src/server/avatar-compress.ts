import type { RinEnv } from "@openrin/server";
import { resolveImagesBinding } from "@openrin/server/bindings";
import {
  FRIEND_AVATAR_MAX_DIM,
  FRIEND_AVATAR_QUALITY,
  FRIEND_AVATAR_RECOMPRESS_SIZE_THRESHOLD,
} from "../lib/avatar-compress-contracts.ts";

export { FRIEND_AVATAR_MAX_DIM, FRIEND_AVATAR_QUALITY, FRIEND_AVATAR_RECOMPRESS_SIZE_THRESHOLD };

const SKIPPED_AVATAR_MIMES = new Set(["image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon"]);

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
};

export interface CompressedAvatarResult {
  bytes: Uint8Array;
  mimeType: string;
  ext: string;
  width?: number;
  height?: number;
  compressed: boolean;
}

type ImagesBindingWithInfo = ImagesBinding & {
  info?: (stream: ReadableStream<Uint8Array>) => Promise<{ width?: number; height?: number }>;
};

export function isNonCompressibleAvatarMime(mimeType: string): boolean {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return SKIPPED_AVATAR_MIMES.has(normalized);
}

export function isNonCompressibleAvatarUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed, "https://local.invalid");
    const lowerPath = parsed.pathname.toLowerCase();
    return lowerPath.endsWith(".svg") || lowerPath.endsWith(".ico");
  } catch {
    const lower = trimmed.toLowerCase().split(/[?#]/, 1)[0] ?? "";
    return lower.endsWith(".svg") || lower.endsWith(".ico");
  }
}

async function readImageDimensions(
  binding: ImagesBindingWithInfo,
  bytes: Uint8Array,
): Promise<{ width?: number; height?: number }> {
  if (typeof binding.info !== "function") return {};
  try {
    const info = await binding.info(new Response(bytes as unknown as BodyInit).body!);
    if (!info || !("width" in info) || !("height" in info)) return {};
    return {
      width: typeof info.width === "number" && info.width > 0 ? Math.round(info.width) : undefined,
      height:
        typeof info.height === "number" && info.height > 0 ? Math.round(info.height) : undefined,
    };
  } catch {
    return {};
  }
}

export async function compressAvatarBytesWithImages(
  env: RinEnv,
  bytes: Uint8Array,
  mimeType: string,
): Promise<CompressedAvatarResult> {
  const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const original: CompressedAvatarResult = {
    bytes,
    mimeType: normalizedMime,
    ext: MIME_TO_EXT[normalizedMime] ?? "bin",
    compressed: false,
  };

  if (bytes.byteLength === 0 || !normalizedMime.startsWith("image/")) return original;
  if (SKIPPED_AVATAR_MIMES.has(normalizedMime)) return original;

  const images = resolveImagesBinding(env);
  if (!images) return original;

  try {
    const binding = images.binding as ImagesBindingWithInfo;
    const { width: origWidth, height: origHeight } = await readImageDimensions(binding, bytes);

    const isAnimated = normalizedMime === "image/gif" || normalizedMime === "image/webp";
    const result = await binding
      .input(new Response(bytes as unknown as BodyInit).body!)
      .transform({
        width: FRIEND_AVATAR_MAX_DIM,
        height: FRIEND_AVATAR_MAX_DIM,
        fit: "scale-down",
      })
      .output({
        format: "image/webp",
        quality: FRIEND_AVATAR_QUALITY,
        ...(isAnimated ? { anim: true } : {}),
      });

    const outBytes = new Uint8Array(await new Response(result.image()).arrayBuffer());
    if (outBytes.byteLength === 0) return original;

    const exceededDim =
      (origWidth ?? 0) > FRIEND_AVATAR_MAX_DIM || (origHeight ?? 0) > FRIEND_AVATAR_MAX_DIM;
    const isSmaller = outBytes.byteLength < bytes.byteLength;
    if (!isSmaller && !exceededDim) return original;

    let outWidth = origWidth;
    let outHeight = origHeight;
    if (origWidth && origHeight) {
      const scale = Math.min(1, FRIEND_AVATAR_MAX_DIM / Math.max(origWidth, origHeight));
      outWidth = Math.max(1, Math.round(origWidth * scale));
      outHeight = Math.max(1, Math.round(origHeight * scale));
    } else {
      const outDims = await readImageDimensions(binding, outBytes);
      outWidth = outDims.width;
      outHeight = outDims.height;
    }

    return {
      bytes: outBytes,
      mimeType: "image/webp",
      ext: "webp",
      width: outWidth,
      height: outHeight,
      compressed: true,
    };
  } catch {
    return original;
  }
}
