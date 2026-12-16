import { isCompressibleImageMime, type MediaAssetDTO } from "@openrin/contracts";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import { insertRow, prepInsert, type TableRow } from "@openrin/db";
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";
import { resolveImagesBinding } from "./cf-bindings.ts";
import type { ServerEnv } from "./env.ts";
import { AppError } from "./errors.ts";
import { sniffImageMimeFromBytes } from "./image-mime.ts";
import {
  compressAssetWithImagesBinding,
  type IncomingMediaVariant,
  storeMediaVariants,
} from "./media-compress.ts";
import type { RouterContext } from "./router.ts";
import { enqueueOrRunTask } from "./runtime.ts";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "./settings-store.ts";
import {
  encodeStorageKey,
  joinStorageKey,
  normalizeHttpUrl,
  resolveR2Bucket,
  signAndFetchS3,
} from "./storage.ts";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_PUBLIC_AVATAR_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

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

export interface StoreUploadedImageOptions {
  preloadedS3Cfg?: StoredStorageConfig;
  deferDbInsert?: boolean;
  width?: number;
  height?: number;
  pregeneratedVariants?: IncomingMediaVariant[];
  maxBytes?: number;
  verifyMagicBytes?: boolean;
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
  const maxBytes = options?.maxBytes ?? MAX_UPLOAD_BYTES;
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
    const sanitizedSvg = sanitizeRenderedHtml(rawSvg).trim();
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

  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const s3Cfg =
    options?.preloadedS3Cfg ??
    (await readSetting<StoredStorageConfig>(
      c.get("db"),
      SETTING_KEYS.STORAGE_S3,
      DEFAULT_STORAGE_S3,
    ));
  const key = joinStorageKey(
    s3Cfg.s3Folder ?? "",
    `uploads/${yyyy}/${mm}/${crypto.randomUUID()}.${ext}`,
  );

  let url = "";
  let backend: "r2" | "s3" = "r2";
  const r2 = resolveR2Bucket(c.env);

  if (r2) {
    await r2.bucket.put(key, bytes, {
      httpMetadata: { contentType: file.type },
    });
    const accessHost = normalizeHttpUrl(s3Cfg.s3AccessHost);
    const encodedKey = encodeStorageKey(key);
    url = accessHost ? `${accessHost}/${encodedKey}` : `/blob/${encodedKey}`;
    backend = "r2";
  } else {
    if (!s3Cfg.s3Endpoint || !s3Cfg.s3Bucket || !s3Cfg.s3AccessKeyId || !s3Cfg.s3SecretAccessKey) {
      throw new AppError("BAD_REQUEST", 400, "media.storageNotConfigured");
    }

    const uploaded = await signAndFetchS3(s3Cfg, "PUT", key, bytes, file.type);
    url = uploaded.publicUrl;
    backend = "s3";
  }

  const createdAt = new Date().toISOString();
  const rowData = {
    key,
    url,
    mime_type: file.type,
    size_bytes: file.size,
    ...(options?.width && options.width > 0 ? { width: Math.round(options.width) } : {}),
    ...(options?.height && options.height > 0 ? { height: Math.round(options.height) } : {}),
    storage_backend: backend,
    uploader_id: uploaderId,
    created_at: createdAt,
  };

  if (options?.deferDbInsert) {
    return {
      asset: {
        id: 0,
        key,
        url,
        mimeType: file.type,
        sizeBytes: file.size,
        width: options.width ?? null,
        height: options.height ?? null,
        storageBackend: backend,
        uploaderId,
        createdAt,
        referenceCount: 0,
        references: [],
        categories: [],
        variants: [],
      },
      insertStmt: prepInsert(c.get("db"), "media_assets", rowData),
    };
  }

  const inserted = await insertRow(c.get("db"), "media_assets", rowData);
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
        },
      );
    } catch {
      dto.variants = [];
    }
  } else if (
    resolveImagesBinding(c.env) &&
    isCompressibleImageMime(file.type, { allowAnimated: true })
  ) {
    const db = c.get("db");
    await enqueueOrRunTask(
      c.env,
      c.executionCtx,
      { type: "media-compress", data: { assetId: inserted.id, overwrite: false } },
      async () => {
        await compressAssetWithImagesBinding(c.env, db, inserted.id, { overwrite: false });
      },
    );
  }

  return dto;
}
