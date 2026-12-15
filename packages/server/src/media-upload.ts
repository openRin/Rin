import type { MediaAssetDTO } from "@rin/contracts";
import { readSetting, SETTING_KEYS } from "@rin/core";
import { mediaAssets } from "@rin/db";
import type { Context } from "hono";
import type { ServerEnv } from "./env.ts";
import { AppError } from "./errors.ts";
import type { StoredStorageConfig } from "./routes/admin-settings.ts";
import { encodeStorageKey, joinStorageKey, resolveR2Bucket, signAndFetchS3 } from "./storage.ts";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

export function toMediaDto(row: typeof mediaAssets.$inferSelect): MediaAssetDTO {
  return {
    id: row.id,
    key: row.key,
    url: row.url,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    storageBackend: row.storageBackend as "r2" | "s3",
    uploaderId: row.uploaderId,
    createdAt: row.createdAt,
    referenceCount: 0,
    references: [],
    categories: [],
  };
}

export async function storeUploadedImage(
  c: Context<ServerEnv>,
  file: File,
  uploaderId: number | null,
): Promise<MediaAssetDTO> {
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
  }

  const ext = ALLOWED_IMAGE_MIME_TO_EXT[file.type];
  if (!ext) {
    throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
  }

  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const s3Cfg = await readSetting<StoredStorageConfig>(c.get("db"), SETTING_KEYS.STORAGE_S3, {
    s3Endpoint: "",
    s3Bucket: "",
    s3Region: "auto",
    s3AccessHost: "",
    s3AccessKeyId: "",
    s3ForcePathStyle: false,
    s3Folder: "",
    s3SecretAccessKey: "",
  });
  const key = joinStorageKey(
    s3Cfg.s3Folder ?? "",
    `uploads/${yyyy}/${mm}/${crypto.randomUUID()}.${ext}`,
  );
  const bytes = new Uint8Array(await file.arrayBuffer());

  let url = "";
  let backend: "r2" | "s3" = "r2";
  const r2 = resolveR2Bucket(c.env);

  if (r2) {
    await r2.bucket.put(key, bytes, {
      httpMetadata: { contentType: file.type },
    });
    const accessHost = s3Cfg.s3AccessHost.trim().replace(/\/+$/, "");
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

  const inserted = await c
    .get("db")
    .insert(mediaAssets)
    .values({
      key,
      url,
      mimeType: file.type,
      sizeBytes: file.size,
      storageBackend: backend,
      uploaderId,
    })
    .returning();

  return toMediaDto(inserted[0]!);
}
