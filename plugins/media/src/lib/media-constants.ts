import type { MediaAssetDTO } from "@openrin/contracts";
import type { TableRow } from "@openrin/db";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_SVG_UPLOAD_BYTES = 512 * 1024;
export const MAX_PUBLIC_AVATAR_BYTES = 2 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/x-icon": "ico",
  "image/svg+xml": "svg",
};

export function normalizeMime(raw: string | null | undefined): string {
  return raw?.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function toMediaDto(row: TableRow<"media_assets">): MediaAssetDTO {
  return {
    id: row.id,
    key: row.key,
    url: row.url,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    width: row.width ?? null,
    height: row.height ?? null,
    storageBackend: row.storage_backend as "r2" | "s3",
    uploaderId: row.uploader_id,
    createdAt: row.created_at,
    referenceCount: 0,
    references: [],
    categories: [],
    variants: [],
  };
}
