import type { ImportResultDTO } from "@openrin/blog-core/contracts";
import { prepInsert, type RinDatabase } from "@openrin/db";
import { sanitizeSvg } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { resolveImageMimeAndExt } from "@openrin/server/image-mime";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { joinStorageKey, putStorageObject, resolveR2Bucket } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";
import type { RinArchiveData, RinArchiveImageEntry } from "./archive.ts";

const UPLOAD_CONCURRENCY = 6;

export async function uploadArchiveImages(params: {
  db: RinDatabase;
  env: ServerEnv["Bindings"];
  userId: number;
  archive: RinArchiveData;
  imagesToProcess: RinArchiveImageEntry[];
  isV2: boolean;
  existingMediaRows: Array<{ url: string }>;
  rawS3Json: string | undefined;
  stats: ImportResultDTO;
}): Promise<{
  urlRewriteMap: Map<string, string>;
  zipPathToUploadedUrl: Map<string, string>;
  mediaInsertStmts: D1PreparedStatement[];
}> {
  const { db, env, userId, archive, imagesToProcess, isV2, existingMediaRows, rawS3Json, stats } =
    params;
  const urlRewriteMap = new Map<string, string>();
  const zipPathToUploadedUrl = new Map<string, string>();
  const mediaInsertStmts: D1PreparedStatement[] = [];

  if (imagesToProcess.length === 0) {
    return { urlRewriteMap, zipPathToUploadedUrl, mediaInsertStmts };
  }

  const r2 = resolveR2Bucket(env);
  const existingMediaUrls = new Set(existingMediaRows.map((m) => m.url));
  const s3Cfg = r2 ? null : safeJsonParse<StoredStorageConfig>(rawS3Json, DEFAULT_STORAGE_S3);
  const hasS3 = Boolean(
    s3Cfg?.s3Endpoint && s3Cfg.s3Bucket && s3Cfg.s3AccessKeyId && s3Cfg.s3SecretAccessKey,
  );

  if (!r2 && !hasS3) {
    stats.errors.push(
      "No R2 or S3 media storage configured; kept original image URLs without uploading binary files.",
    );
    return { urlRewriteMap, zipPathToUploadedUrl, mediaInsertStmts };
  }

  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");

  interface UploadGroup {
    bytes: Uint8Array;
    sampleImg: RinArchiveImageEntry;
    paths: string[];
    originalUrls: string[];
  }
  const uploadGroupsByHash = new Map<string, UploadGroup>();
  const seenPaths = new Set<string>();

  for (const img of imagesToProcess) {
    if (seenPaths.has(img.path)) continue;
    if (!isV2 && existingMediaUrls.has(img.originalUrl)) continue;
    const bytes = archive.imageFiles.get(img.path);
    if (!bytes || bytes.byteLength === 0) continue;
    seenPaths.add(img.path);

    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource),
    );
    const hashHex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
    const existingGroup = uploadGroupsByHash.get(hashHex);
    if (existingGroup) {
      existingGroup.paths.push(img.path);
      if (!isV2) existingGroup.originalUrls.push(img.originalUrl);
    } else {
      uploadGroupsByHash.set(hashHex, {
        bytes,
        sampleImg: img,
        paths: [img.path],
        originalUrls: isV2 ? [] : [img.originalUrl],
      });
    }
  }

  const uploadTargets = [...uploadGroupsByHash.values()];
  let cursor = 0;
  const workerCount = Math.min(UPLOAD_CONCURRENCY, uploadTargets.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < uploadTargets.length) {
        const idx = cursor;
        cursor += 1;
        const group = uploadTargets[idx]!;
        const { sampleImg, bytes } = group;
        try {
          const { mimeType, ext } = resolveImageMimeAndExt(
            bytes,
            sampleImg.mimeType,
            sampleImg.path,
          );
          let uploadBytes = bytes;
          if (mimeType === "image/svg+xml" || ext === "svg") {
            const rawSvg = new TextDecoder().decode(bytes);
            const sanitizedSvg = sanitizeSvg(rawSvg).trim();
            if (!sanitizedSvg || !/<svg\b/i.test(sanitizedSvg)) {
              throw new Error("Invalid SVG content");
            }
            uploadBytes = new TextEncoder().encode(sanitizedSvg);
          }
          const key = joinStorageKey(
            s3Cfg?.s3Folder ?? "",
            `uploads/${yyyy}/${mm}/${crypto.randomUUID()}.${ext}`,
          );
          const { url: newUrl, backend } = await putStorageObject(
            env,
            s3Cfg,
            key,
            uploadBytes,
            mimeType,
          );
          mediaInsertStmts.push(
            prepInsert(db, "media_assets", {
              key,
              url: newUrl,
              mime_type: mimeType,
              size_bytes: uploadBytes.byteLength,
              storage_backend: backend,
              uploader_id: userId,
              created_at: new Date().toISOString(),
            }),
          );
          for (const p of group.paths) {
            zipPathToUploadedUrl.set(p, newUrl);
          }
          for (const u of group.originalUrls) {
            urlRewriteMap.set(u, newUrl);
          }
          stats.importedMedia = (stats.importedMedia ?? 0) + 1;
        } catch (err) {
          stats.errors.push(
            `image ${sampleImg.path}: ${err instanceof Error ? err.message : "upload failed"}`,
          );
        }
      }
    }),
  );

  return { urlRewriteMap, zipPathToUploadedUrl, mediaInsertStmts };
}
