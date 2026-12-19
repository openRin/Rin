import { MEDIA_VARIANT_PRESETS } from "@openrin/contracts";
import { isAdmin, SETTING_KEYS } from "@openrin/core";
import type { TableRow } from "@openrin/db";
import { AppError } from "@openrin/server/errors";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { safeJsonParse } from "@openrin/server/utils";
import {
  type IncomingMediaVariant,
  isBatchMediaCompressJobActive,
  readBatchMediaCompressJob,
} from "../lib/media-compress-job.ts";
import { MAX_UPLOAD_BYTES } from "../lib/media-constants.ts";

export const ALLOWED_VARIANT_MIMES = new Set([
  "image/webp",
  "image/avif",
  "image/jpeg",
  "image/png",
]);

const EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  json: "application/json",
  txt: "text/plain",
  md: "text/markdown",
  zip: "application/zip",
};

export function parsePositiveDim(val: unknown): number | undefined {
  if (typeof val !== "string" && typeof val !== "number") return undefined;
  const num = Number.parseInt(String(val), 10);
  return Number.isFinite(num) && num > 0 && num <= 16384 ? num : undefined;
}

export function assertValidVariantFile(file: File): string {
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
  }
  const mimeType = file.type || "image/webp";
  if (!ALLOWED_VARIANT_MIMES.has(mimeType)) {
    throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
  }
  return mimeType;
}

export function assertContentLengthWithin(rawHeader: string | undefined, maxBytes: number): void {
  const contentLength = Number.parseInt(rawHeader ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
  }
}

export async function parseVariantsFromBody(
  body: Record<string, unknown>,
): Promise<IncomingMediaVariant[]> {
  const result: IncomingMediaVariant[] = [];
  for (const spec of MEDIA_VARIANT_PRESETS) {
    const file = body[`variant_${spec.preset}`];
    if (file instanceof File && file.size > 0) {
      const mimeType = assertValidVariantFile(file);
      const w = parsePositiveDim(body[`variant_${spec.preset}_w`]) ?? spec.maxWidth;
      const h = parsePositiveDim(body[`variant_${spec.preset}_h`]) ?? w;
      result.push({
        preset: spec.preset,
        width: w,
        height: h,
        bytes: new Uint8Array(await file.arrayBuffer()),
        mimeType,
      });
    }
  }
  return result;
}

export function guessMimeFromKey(key: string): { mimeType: string; isImage: boolean } {
  const dot = key.lastIndexOf(".");
  const ext = dot !== -1 ? key.slice(dot + 1).toLowerCase() : "";
  const mimeType = EXT_TO_MIME[ext] ?? "application/octet-stream";
  return { mimeType, isImage: mimeType.startsWith("image/") };
}

export function parseS3Config(rawJson: string | undefined): StoredStorageConfig | null {
  if (!rawJson) return null;
  return safeJsonParse<StoredStorageConfig | null>(rawJson, null);
}

export function parseS3ConfigWithDefault(rawJson: string | undefined): StoredStorageConfig {
  return safeJsonParse<StoredStorageConfig>(rawJson, DEFAULT_STORAGE_S3);
}

export async function assertNoActiveCompressJob(rawDb: D1Database): Promise<void> {
  const activeJob = await readBatchMediaCompressJob(rawDb);
  if (isBatchMediaCompressJobActive(activeJob)) {
    throw new AppError("CONFLICT", 409, "media.compressInProgress");
  }
}

export async function loadOwnedMediaAssetWithS3(
  db: D1Database,
  id: number,
  user: { id: number; role: string },
): Promise<{ asset: TableRow<"media_assets">; rawS3Json?: string }> {
  const [assetRes, s3Res] = await db.batch([
    db.prepare("SELECT * FROM media_assets WHERE id = ? LIMIT 1").bind(id),
    db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.STORAGE_S3),
  ]);
  const asset = assetRes?.results?.[0] as TableRow<"media_assets"> | undefined;
  if (!asset) {
    throw new AppError("NOT_FOUND", 404, "media.notFound");
  }
  if (asset.uploader_id !== user.id && !isAdmin(user.role)) {
    throw new AppError("FORBIDDEN", 403, "media.cannotDeleteOther");
  }
  return {
    asset,
    rawS3Json: (s3Res?.results?.[0] as { value_json?: string } | undefined)?.value_json,
  };
}
