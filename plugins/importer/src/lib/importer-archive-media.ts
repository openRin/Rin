import { Buffer } from "node:buffer";
import type { ImportResultDTO } from "@openrin/blog-core/contracts";
import { prepInsert, type RinDatabase, type TableRow } from "@openrin/db";
import { sanitizeSvg } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { resolveImageMimeAndExt } from "@openrin/server/image-mime";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import {
  getStorageObject,
  joinStorageKey,
  putStorageObject,
  resolveR2Bucket,
} from "@openrin/server/storage";
import { safeFetchRemoteBytes, safeJsonParse } from "@openrin/server/utils";
import {
  extractImageUrlsFromText,
  extractInlineDataImagesToRelative,
  type RinArchiveData,
  type RinArchiveFeed,
  type RinArchiveImageEntry,
  type RinArchiveMoment,
  type RinArchiveStreamWriter,
  rewriteImageUrls,
} from "./archive.ts";
import {
  resolveArchiveRefUrl,
  resolveArchiveRelativePath,
  rewriteRelativeRefsInText,
  splitUrlFragment,
} from "./archive-yaml.ts";

const MAX_EXPORT_IMAGE_BYTES = 10 * 1024 * 1024;
const EXTERNAL_FETCH_TIMEOUT_MS = 3000;

async function forEachConcurrent<T>(
  items: T[],
  limit: number,
  processItem: (item: T) => Promise<void>,
) {
  const pending = items.values();
  async function worker() {
    for (const item of pending) await processItem(item);
  }
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, worker));
}

async function fetchExternalImage(rawUrl: string) {
  if (!/^https?:\/\//i.test(rawUrl)) return null;
  try {
    // The SDK checks credentials, protocols and blocked hosts on every hop (max 3 redirects).
    const image = await safeFetchRemoteBytes(rawUrl, {
      maxBytes: MAX_EXPORT_IMAGE_BYTES,
      timeoutMs: EXTERNAL_FETCH_TIMEOUT_MS,
    });
    return {
      bytes: image.bytes,
      contentType: image.contentType.split(";")[0]?.trim() || "image/png",
    };
  } catch {
    // Keep the original link for inaccessible images. URLs may contain credentials.
    console.warn("Archive export skipped a blocked or unreachable external image");
  }
  return null;
}

type MediaAsset = Pick<TableRow<"media_assets">, "key" | "url" | "mime_type" | "storage_backend">;

export function createImageExporter(
  writer: RinArchiveStreamWriter,
  env: ServerEnv["Bindings"],
  assets: MediaAsset[],
  rawS3Json?: string,
) {
  const storage = safeJsonParse<StoredStorageConfig>(rawS3Json, DEFAULT_STORAGE_S3);
  const byUrl = new Map(assets.map((asset) => [asset.url, asset]));
  const failed = new Set<string>();

  return async function writeImages(
    directory: string,
    markdown: string[],
    media: string[],
    cover?: string | null,
  ) {
    let sequence = 0;
    const nextName = (ext: string) => `${String(++sequence).padStart(4, "0")}.${ext}`;
    const inline = new Map<string, { name: string; mime: string; bytes: Uint8Array }>();
    const urls = new Set(media);
    if (cover) urls.add(cover);

    const bodies = markdown.map((text) => {
      const body = extractInlineDataImagesToRelative(text, (mime, ext, bytes, key) => {
        const prior = inline.get(key);
        if (prior) return `./${prior.name}`;
        const name = nextName(ext);
        inline.set(key, { name, mime, bytes });
        return `./${name}`;
      });
      for (const url of extractImageUrlsFromText(body)) urls.add(url);
      return body;
    });
    for (const { name, mime, bytes } of inline.values()) {
      await writer.writeImage(`${directory}/${name}`, mime, bytes);
    }

    const local = new Map<string, string>();
    await forEachConcurrent([...urls], 8, async (url) => {
      if (!url || failed.has(url)) return;
      const asset = byUrl.get(url);
      const image = asset
        ? await getStorageObject(env, storage, asset.key, asset.storage_backend)
        : await fetchExternalImage(url);
      if (!image?.bytes?.length) {
        failed.add(url);
        return;
      }
      const { bytes, contentType } = image;
      const { ext, mimeType } = resolveImageMimeAndExt(bytes, contentType || asset?.mime_type, url);
      const name = url === cover ? `cover.${ext}` : nextName(ext);
      const path = `${directory}/${name}`;
      local.set(url, directory === "friends" ? `./${path}` : `./${name}`);
      await writer.writeImage(path, mimeType, bytes);
    });

    return {
      bodies: bodies.map((body) => rewriteImageUrls(body, local)),
      rewrite: (url: string) => local.get(url) ?? url,
    };
  };
}

function sanitizeImage(bytes: Uint8Array, mimeType: string, ext: string) {
  if (mimeType !== "image/svg+xml" && ext !== "svg") return bytes;
  const svg = sanitizeSvg(new TextDecoder().decode(bytes)).trim();
  if (!svg || !/<svg\b/i.test(svg)) throw new Error("Invalid SVG content");
  return new TextEncoder().encode(svg);
}

interface ImageImport {
  db: RinDatabase;
  env: ServerEnv["Bindings"];
  userId: number;
  archive: RinArchiveData;
  stats: ImportResultDTO;
}

interface UploadOptions extends ImageImport {
  imagesToProcess: RinArchiveImageEntry[];
  isV2: boolean;
  existingMediaRows: Array<{ url: string }>;
  rawS3Json: string | undefined;
}

export async function uploadArchiveImages(params: UploadOptions) {
  const { db, env, userId, archive, imagesToProcess, isV2, stats } = params;
  const urlRewriteMap = new Map<string, string>();
  const zipPathToUploadedUrl = new Map<string, string>();
  const mediaInsertStmts: D1PreparedStatement[] = [];
  const result = { urlRewriteMap, zipPathToUploadedUrl, mediaInsertStmts };
  if (!imagesToProcess.length) return result;

  const bucket = resolveR2Bucket(env);
  const storage = bucket
    ? null
    : safeJsonParse<StoredStorageConfig>(params.rawS3Json, DEFAULT_STORAGE_S3);
  if (
    !bucket &&
    !(storage?.s3Endpoint && storage.s3Bucket && storage.s3AccessKeyId && storage.s3SecretAccessKey)
  ) {
    stats.errors.push(
      "No R2 or S3 media storage configured; kept original image URLs without uploading binary files.",
    );
    return result;
  }

  const existing = new Set(params.existingMediaRows.map((row) => row.url));
  const seenPaths = new Set<string>();
  const groups = new Map<string, RinArchiveImageEntry[]>();
  for (const image of imagesToProcess) {
    if (seenPaths.has(image.path) || (!isV2 && existing.has(image.originalUrl))) continue;
    const bytes = archive.imageFiles.get(image.path);
    if (!bytes?.length) continue;
    seenPaths.add(image.path);
    const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
    const hash = Buffer.from(digest).toString("hex");
    const group = groups.get(hash) ?? [];
    group.push(image);
    groups.set(hash, group);
  }

  const month = new Date().toISOString().slice(0, 7).replace("-", "/");
  await forEachConcurrent([...groups.values()], 6, async (images) => {
    const sample = images[0]!;
    const bytes = archive.imageFiles.get(sample.path)!;
    try {
      const { mimeType, ext } = resolveImageMimeAndExt(bytes, sample.mimeType, sample.path);
      const body = sanitizeImage(bytes, mimeType, ext);
      const key = joinStorageKey(
        storage?.s3Folder ?? "",
        `uploads/${month}/${crypto.randomUUID()}.${ext}`,
      );
      const { url, backend } = await putStorageObject(env, storage, key, body, mimeType);
      mediaInsertStmts.push(
        prepInsert(db, "media_assets", {
          key,
          url,
          mime_type: mimeType,
          size_bytes: body.byteLength,
          storage_backend: backend,
          uploader_id: userId,
          created_at: new Date().toISOString(),
        }),
      );
      for (const image of images) {
        zipPathToUploadedUrl.set(image.path, url);
        if (!isV2) urlRewriteMap.set(image.originalUrl, url);
      }
      stats.importedMedia = (stats.importedMedia ?? 0) + 1;
    } catch (err) {
      stats.errors.push(
        `image ${sample.path}: ${err instanceof Error ? err.message : "upload failed"}`,
      );
    }
  });
  return result;
}

export function createImageImporter(params: ImageImport) {
  const { archive, env } = params;
  const isV2 = archive.manifest.version === "rin-export-v2";
  const needed = new Set<string>();
  function record(directory: string, ref: unknown) {
    if (typeof ref !== "string" || !ref.trim()) return;
    const url = ref.trim();
    if (isV2) {
      const path = resolveArchiveRelativePath(directory, url);
      if (path) needed.add(path);
    } else {
      needed.add(url);
      const { base } = splitUrlFragment(url);
      if (base) needed.add(base);
    }
  }

  function scanContent(item: RinArchiveFeed | RinArchiveMoment) {
    const directory = item.baseDir ?? "";
    const scan = (text: string) => {
      for (const url of extractImageUrlsFromText(text)) record(directory, url);
    };
    scan(item.content ?? "");
    for (const translation of Object.values(item.translations ?? {})) {
      scan(translation.contentMd ?? "");
    }
  }
  for (const feed of archive.feeds) {
    scanContent(feed);
    record(feed.baseDir ?? "", feed.coverImage);
  }
  for (const moment of archive.moments) {
    scanContent(moment);
    for (const url of moment.mediaUrls ?? []) record(moment.baseDir ?? "", url);
  }
  for (const friend of archive.friends) record(friend.baseDir ?? "", friend.avatar);
  const imagesToProcess = archive.images.filter((image) =>
    needed.has(isV2 ? image.path : image.originalUrl),
  );
  return {
    needsStorage: imagesToProcess.length > 0 && !resolveR2Bucket(env),
    originalUrls: isV2 ? [] : imagesToProcess.map((image) => image.originalUrl).filter(Boolean),
    async upload(existingMediaRows: { url: string }[], rawS3Json?: string) {
      const { mediaInsertStmts, zipPathToUploadedUrl, urlRewriteMap } = await uploadArchiveImages({
        ...params,
        imagesToProcess,
        isV2,
        existingMediaRows,
        rawS3Json,
      });
      return {
        mediaInsertStmts,
        url: (ref: string, directory = "") =>
          resolveArchiveRefUrl(ref, directory, zipPathToUploadedUrl, urlRewriteMap),
        markdown: (body: string, directory = "") =>
          rewriteRelativeRefsInText(body, directory, zipPathToUploadedUrl, urlRewriteMap),
      };
    },
  };
}
