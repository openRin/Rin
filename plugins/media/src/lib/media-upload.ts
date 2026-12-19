import type {} from "@openrin/blog-core";
import {
  buildR2CacheControl,
  isCompressibleImageMime,
  type MediaAssetDTO,
  normalizeR2CacheConfig,
} from "@openrin/contracts";
import type { RouterContext } from "@openrin/contracts/router";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import { insertRow, prepInsert } from "@openrin/db";
import { sanitizeSvg } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { resolveImagesBinding } from "@openrin/server/bindings";
import { AppError } from "@openrin/server/errors";
import { sniffImageMimeFromBytes } from "@openrin/server/image-mime";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import {
  DEFAULT_MEDIA_CACHE_CONTROL,
  joinStorageKey,
  putStorageObject,
} from "@openrin/server/storage";
import { enqueueTask } from "@openrin/server/task-queue";
import { safeJsonParse } from "@openrin/server/utils";
import type { IncomingMediaVariant } from "./media-compress-job.ts";
import { storeMediaVariants } from "./media-compress-variants.ts";
import {
  ALLOWED_IMAGE_MIME_TO_EXT,
  isMissingBlurhashColumnError,
  MAX_PUBLIC_AVATAR_BYTES,
  MAX_SVG_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  normalizeBlurHash,
  toMediaDto,
} from "./media-constants.ts";

export function buildMediaUploadKey(folder: string | undefined, ext: string): string {
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  return joinStorageKey(folder ?? "", `uploads/${yyyy}/${mm}/${crypto.randomUUID()}.${ext}`);
}

export async function insertMediaAssetWithBlurhashFallback<
  T extends Parameters<typeof insertRow<"media_assets">>[2] & { blurhash?: string },
>(db: Parameters<typeof insertRow<"media_assets">>[0], rowData: T) {
  try {
    return await insertRow(db, "media_assets", rowData);
  } catch (err) {
    if (!rowData.blurhash || !isMissingBlurhashColumnError(err)) throw err;
    const { blurhash: _drop, ...fallbackRowData } = rowData;
    return await insertRow(db, "media_assets", fallbackRowData);
  }
}

export {
  ALLOWED_IMAGE_MIME_TO_EXT,
  MAX_PUBLIC_AVATAR_BYTES,
  MAX_SVG_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  toMediaDto,
};

export interface StoreUploadedImageOptions {
  preloadedS3Cfg?: StoredStorageConfig;
  deferDbInsert?: boolean;
  width?: number;
  height?: number;
  blurhash?: string | null;
  pregeneratedVariants?: IncomingMediaVariant[];
  maxBytes?: number;
  verifyMagicBytes?: boolean;
  skipAutoCompress?: boolean;
}

export async function storeUploadedImage(
  c: RouterContext<ServerEnv>,
  file: File,
  uploaderId: number | null,
  options?: StoreUploadedImageOptions & { deferDbInsert?: false },
): Promise<MediaAssetDTO>;
export async function storeUploadedImage(
  c: RouterContext<ServerEnv>,
  file: File,
  uploaderId: number | null,
  options: StoreUploadedImageOptions & { deferDbInsert: true },
): Promise<{ asset: MediaAssetDTO; insertStmt: D1PreparedStatement }>;
export async function storeUploadedImage(
  c: RouterContext<ServerEnv>,
  file: File,
  uploaderId: number | null,
  options?: StoreUploadedImageOptions,
): Promise<MediaAssetDTO | { asset: MediaAssetDTO; insertStmt: D1PreparedStatement }> {
  const isSvg = file.type === "image/svg+xml";
  const maxBytes = options?.maxBytes ?? (isSvg ? MAX_SVG_UPLOAD_BYTES : MAX_UPLOAD_BYTES);
  if (file.size <= 0 || file.size > maxBytes) {
    throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
  }

  const ext = ALLOWED_IMAGE_MIME_TO_EXT[file.type];
  if (!ext) {
    throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
  }

  let bytes: Uint8Array = new Uint8Array(await file.arrayBuffer());
  if (file.type === "image/svg+xml") {
    if (options?.verifyMagicBytes) {
      throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
    }
    const rawSvg = new TextDecoder().decode(bytes);
    const sanitizedSvg = sanitizeSvg(rawSvg).trim();
    if (!/<svg\b/i.test(sanitizedSvg)) {
      throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
    }
    bytes = new TextEncoder().encode(sanitizedSvg);
  } else if (options?.verifyMagicBytes) {
    const detected = sniffImageMimeFromBytes(bytes.subarray(0, 16));
    if (!detected || detected.mimeType !== file.type) {
      throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
    }
  }

  let s3Cfg: StoredStorageConfig = options?.preloadedS3Cfg ?? DEFAULT_STORAGE_S3;
  let rawR2Cache: unknown = null;
  if (options?.preloadedS3Cfg !== undefined) {
    rawR2Cache = await readSetting<unknown>(c.get("db"), SETTING_KEYS.R2_CACHE_CONFIG, null);
  } else {
    const res = await c
      .get("db")
      .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
      .bind(SETTING_KEYS.STORAGE_S3, SETTING_KEYS.R2_CACHE_CONFIG)
      .all<{ key: string; value_json: string }>();
    const rows = res.results ?? [];
    const rawS3 = rows.find((r) => r.key === SETTING_KEYS.STORAGE_S3)?.value_json;
    const rawCache = rows.find((r) => r.key === SETTING_KEYS.R2_CACHE_CONFIG)?.value_json;
    s3Cfg = rawS3
      ? safeJsonParse<StoredStorageConfig>(rawS3, DEFAULT_STORAGE_S3)
      : DEFAULT_STORAGE_S3;
    rawR2Cache = rawCache ? safeJsonParse<unknown>(rawCache, null) : null;
  }
  const mediaCacheControl = buildR2CacheControl(
    normalizeR2CacheConfig(rawR2Cache).media,
    DEFAULT_MEDIA_CACHE_CONTROL,
  );
  const key = buildMediaUploadKey(s3Cfg.s3Folder, ext);

  const { url, backend } = await putStorageObject(
    c.env,
    s3Cfg,
    key,
    bytes,
    file.type,
    mediaCacheControl,
  );

  const createdAt = new Date().toISOString();
  const validBlurhash = normalizeBlurHash(options?.blurhash);
  const rowData = {
    key,
    url,
    mime_type: file.type,
    size_bytes: file.size,
    ...(options?.width && options.width > 0 ? { width: Math.round(options.width) } : {}),
    ...(options?.height && options.height > 0 ? { height: Math.round(options.height) } : {}),
    ...(validBlurhash ? { blurhash: validBlurhash } : {}),
    storage_backend: backend,
    uploader_id: uploaderId,
    created_at: createdAt,
  };

  if (options?.deferDbInsert) {
    return {
      asset: toMediaDto({
        id: 0,
        key,
        url,
        mime_type: file.type,
        size_bytes: file.size,
        width: options.width ?? null,
        height: options.height ?? null,
        blurhash: validBlurhash,
        storage_backend: backend,
        uploader_id: uploaderId,
        created_at: createdAt,
      }),
      insertStmt: prepInsert(c.get("db"), "media_assets", rowData),
    };
  }

  const inserted = await insertMediaAssetWithBlurhashFallback(c.get("db"), rowData);
  const dto = toMediaDto(inserted);

  if (options?.pregeneratedVariants && options.pregeneratedVariants.length > 0) {
    try {
      dto.variants = await storeMediaVariants(
        c.env,
        c.get("db"),
        inserted,
        options.pregeneratedVariants,
        {
          s3Cfg,
          rawR2Cache,
          skipAssetVerify: true,
        },
      );
    } catch {
      dto.variants = [];
    }
  } else if (
    !options?.skipAutoCompress &&
    resolveImagesBinding(c.env) &&
    isCompressibleImageMime(file.type, { allowAnimated: true })
  ) {
    await enqueueTask(c.env, {
      type: "media-compress",
      data: { assetId: inserted.id, overwrite: false },
    });
  }

  return dto;
}
