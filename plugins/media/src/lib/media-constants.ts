import type { MediaAssetDTO } from "@openrin/contracts";
import type { TableRow } from "@openrin/db";
import { isValidBlurHash } from "@openrin/ui/blurhash";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_SVG_UPLOAD_BYTES = 512 * 1024;
export const MAX_PUBLIC_AVATAR_BYTES = 2 * 1024 * 1024;
export const MAX_BLURHASH_LENGTH = 256;
export const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/x-icon": "ico",
  "image/svg+xml": "svg",
};

export const RASTER_BLURHASH_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
] as const;

export function normalizeMime(raw: string | null | undefined): string {
  return raw?.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function normalizeBlurHash(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_BLURHASH_LENGTH) return null;
  return isValidBlurHash(trimmed) ? trimmed : null;
}

export function isRasterBlurHashMime(mimeType: string): boolean {
  const mime = normalizeMime(mimeType);
  return (RASTER_BLURHASH_MIMES as readonly string[]).includes(mime);
}

export function isMissingBlurhashColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /(?:no such column:\s*(?:[a-z_]+\.)?blurhash|no column named blurhash)/i.test(msg);
}

type MediaRowInput = Omit<TableRow<"media_assets">, "width" | "height" | "blurhash"> & {
  width?: number | null;
  height?: number | null;
  blurhash?: string | null;
};

export function toMediaDto(row: MediaRowInput): MediaAssetDTO {
  return {
    id: row.id,
    key: row.key,
    url: row.url,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    width: row.width ?? null,
    height: row.height ?? null,
    blurhash: row.blurhash || null,
    storageBackend: row.storage_backend as "r2" | "s3",
    uploaderId: row.uploader_id,
    createdAt: row.created_at,
    referenceCount: 0,
    references: [],
    categories: [],
    variants: [],
  };
}
