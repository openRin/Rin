import type { StoredStorageConfig } from "../settings-store.ts";

const ACTIVE_CONTENT_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "text/xml",
  "application/xml",
]);

export const DEFAULT_MEDIA_CACHE_CONTROL = "public, max-age=31536000, immutable";

export function joinStorageKey(folder: string, key: string): string {
  const cleanFolder = folder.trim().replace(/^\/+|\/+$/g, "");
  const cleanKey = key.trim().replace(/^\/+|\/+$/g, "");
  if (!cleanFolder) return cleanKey;
  if (!cleanKey) return cleanFolder;
  return `${cleanFolder}/${cleanKey}`;
}

export function encodeStorageKey(key: string): string {
  return key
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");
}

export function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed.replace(/^\/+/, "")}`;
}

export function buildPublicBlobUrl(
  s3Cfg: Pick<StoredStorageConfig, "s3AccessHost"> | null | undefined,
  objectKey: string,
): string {
  const accessHost = normalizeHttpUrl(s3Cfg?.s3AccessHost ?? "");
  const encodedKey = encodeStorageKey(objectKey);
  return accessHost ? `${accessHost}/${encodedKey}` : `/blob/${encodedKey}`;
}

export function buildSafeR2MediaHttpMetadata(
  contentType: string,
  cacheControl?: string,
): R2HTTPMetadata {
  const rawType = (contentType || "application/octet-stream").toLowerCase().trim();
  const isSvg = rawType.startsWith("image/svg+xml");
  const isActive = !isSvg && [...ACTIVE_CONTENT_TYPES].some((type) => rawType.startsWith(type));
  return {
    contentType: isActive ? "application/octet-stream" : rawType,
    contentDisposition: isActive || isSvg ? "attachment" : "inline",
    cacheControl: cacheControl?.trim() || DEFAULT_MEDIA_CACHE_CONTROL,
  };
}

export function buildSafeBlobHeaders(
  sourceHeaders: Headers,
  fallbackContentType = "application/octet-stream",
): Headers {
  const headers = new Headers();
  for (const name of [
    "Content-Encoding",
    "Content-Length",
    "ETag",
    "Last-Modified",
    "Cache-Control",
  ]) {
    const value = sourceHeaders.get(name);
    if (value) {
      headers.set(name, value);
    }
  }
  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", DEFAULT_MEDIA_CACHE_CONTROL);
  }

  const rawType = (sourceHeaders.get("content-type") || fallbackContentType).toLowerCase();
  const isSvg = rawType.startsWith("image/svg+xml");
  const isActive = !isSvg && [...ACTIVE_CONTENT_TYPES].some((type) => rawType.startsWith(type));

  headers.set("Content-Type", isActive ? "application/octet-stream" : rawType);
  headers.set("Content-Disposition", isActive ? "attachment" : "inline");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set(
    "Content-Security-Policy",
    isSvg
      ? "default-src 'none'; style-src 'unsafe-inline'; sandbox"
      : "default-src 'none'; sandbox",
  );
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  headers.set("Access-Control-Allow-Origin", "*");
  return headers;
}
