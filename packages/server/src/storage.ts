import { Buffer } from "node:buffer";
import { resolveR2Bucket } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import { AppError } from "./errors.ts";
import type { StoredStorageConfig } from "./settings-store.ts";

export { resolveR2Bucket } from "./cf-bindings.ts";

const MAX_STORAGE_READ_BYTES = 10 * 1024 * 1024;

const encoder = new TextEncoder();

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

const ACTIVE_CONTENT_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "text/xml",
  "application/xml",
]);

export function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed.replace(/^\/+/, "")}`;
}

export const DEFAULT_MEDIA_CACHE_CONTROL = "public, max-age=31536000, immutable";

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
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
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

function toHex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");
}

function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const MAX_SIGNING_KEY_CACHE = 16;
const signingKeyCache = new Map<string, ArrayBuffer>();

async function sha256Bytes(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const hash = await crypto.subtle.digest("SHA-256", toOwnedArrayBuffer(bytes));
  return toHex(hash);
}

async function hmacSha256(key: ArrayBuffer | Uint8Array, message: string): Promise<ArrayBuffer> {
  const keyBytes = key instanceof Uint8Array ? toOwnedArrayBuffer(key) : key;
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(message));
}

async function getSigningKey(
  secretKey: string,
  dateStamp: string,
  region: string,
): Promise<ArrayBuffer> {
  const cacheKey = `${dateStamp}|${region}|${secretKey}`;
  const cached = signingKeyCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const kDate = await hmacSha256(encoder.encode(`AWS4${secretKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, "s3");
  const signingKey = await hmacSha256(kService, "aws4_request");
  if (signingKeyCache.size >= MAX_SIGNING_KEY_CACHE) {
    const oldest = signingKeyCache.keys().next().value;
    if (oldest !== undefined) signingKeyCache.delete(oldest);
  }
  signingKeyCache.set(cacheKey, signingKey);
  return signingKey;
}

export function buildS3Target(
  cfg: StoredStorageConfig,
  objectKey: string,
  queryParams?: Record<string, string>,
): { requestUrl: string; publicUrl: string } {
  const baseEndpoint = normalizeHttpUrl(cfg.s3Endpoint);
  const encodedKey = objectKey ? encodeStorageKey(objectKey) : "";
  const ep = new URL(baseEndpoint);
  const epPath = ep.pathname.replace(/\/+$/, "");

  let baseUrl: string;
  if (cfg.s3ForcePathStyle) {
    baseUrl = `${ep.origin}${epPath}/${encodeURIComponent(cfg.s3Bucket.trim())}${encodedKey ? `/${encodedKey}` : ""}`;
  } else {
    baseUrl = `${ep.protocol}//${cfg.s3Bucket.trim()}.${ep.host}${epPath}/${encodedKey}`;
  }

  let requestUrl = baseUrl;
  if (queryParams && Object.keys(queryParams).length > 0) {
    const qs = Object.keys(queryParams)
      .sort()
      .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(queryParams[k]!)}`)
      .join("&");
    requestUrl = `${baseUrl}?${qs}`;
  }

  const accessHost = normalizeHttpUrl(cfg.s3AccessHost);
  const publicUrl = accessHost ? `${accessHost}/${encodedKey}` : `/blob/${encodedKey}`;
  return { requestUrl, publicUrl };
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

async function executeSignedS3(
  cfg: StoredStorageConfig,
  method: "GET" | "HEAD" | "PUT" | "DELETE",
  objectKey: string,
  body?: Uint8Array,
  contentType?: string,
  queryParams?: Record<string, string>,
): Promise<{ response: Response; publicUrl: string }> {
  const { requestUrl, publicUrl } = buildS3Target(cfg, objectKey, queryParams);
  const url = new URL(requestUrl);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = cfg.s3Region.trim() || "auto";
  const payloadHash = method === "PUT" ? "UNSIGNED-PAYLOAD" : EMPTY_SHA256;

  const headers: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (contentType) {
    headers["content-type"] = contentType;
  }

  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join("");
  const signedHeaders = sortedKeys.join(";");
  const canonicalQueryString = queryParams
    ? Object.keys(queryParams)
        .sort()
        .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(queryParams[k]!)}`)
        .join("&")
    : "";

  const canonicalRequest = [
    method,
    url.pathname,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Bytes(canonicalRequest),
  ].join("\n");

  const signingKey = await getSigningKey(cfg.s3SecretAccessKey, dateStamp, region);
  const signature = toHex(await hmacSha256(signingKey, stringToSign));
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.s3AccessKeyId.trim()}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const fetchHeaders = new Headers({
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    Authorization: authorization,
  });
  if (contentType) {
    fetchHeaders.set("Content-Type", contentType);
  }

  const response = await fetch(url.toString(), {
    method,
    headers: fetchHeaders,
    body: body ? toOwnedArrayBuffer(body) : undefined,
  });

  return { response, publicUrl };
}

export async function signAndFetchS3(
  cfg: StoredStorageConfig,
  method: "PUT" | "DELETE",
  objectKey: string,
  body?: Uint8Array,
  contentType?: string,
): Promise<{ publicUrl: string }> {
  const { response, publicUrl } = await executeSignedS3(cfg, method, objectKey, body, contentType);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`S3 ${method} failed (${response.status}): ${text.slice(0, 200)}`);
  }
  return { publicUrl };
}

export async function fetchS3Object(
  cfg: StoredStorageConfig,
  objectKey: string,
  method: "GET" | "HEAD" = "GET",
): Promise<Response | null> {
  const { response } = await executeSignedS3(cfg, method, objectKey);
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`S3 ${method} failed (${response.status})`);
  }
  return response;
}

export function buildPublicBlobUrl(
  s3Cfg: Pick<StoredStorageConfig, "s3AccessHost"> | null | undefined,
  objectKey: string,
): string {
  const accessHost = normalizeHttpUrl(s3Cfg?.s3AccessHost ?? "");
  const encodedKey = encodeStorageKey(objectKey);
  return accessHost ? `${accessHost}/${encodedKey}` : `/blob/${encodedKey}`;
}

export async function createPresignedS3PutUrl(
  cfg: StoredStorageConfig,
  objectKey: string,
  contentType: string,
  expiresSeconds = 600,
): Promise<{
  uploadUrl: string;
  publicUrl: string;
  headers: Record<string, string>;
  expiresAt: string;
}> {
  const { requestUrl, publicUrl } = buildS3Target(cfg, objectKey);
  const url = new URL(requestUrl);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = cfg.s3Region.trim() || "auto";
  const ttl = Math.max(60, Math.min(3600, Math.floor(expiresSeconds)));
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const signedHeaders = "content-type;host";

  const queryParams: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.s3AccessKeyId.trim()}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(ttl),
    "X-Amz-SignedHeaders": signedHeaders,
  };
  const canonicalQueryString = Object.keys(queryParams)
    .sort()
    .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(queryParams[k]!)}`)
    .join("&");

  const canonicalHeaders = `content-type:${contentType}\nhost:${url.host}\n`;
  const canonicalRequest = [
    "PUT",
    url.pathname,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Bytes(canonicalRequest),
  ].join("\n");

  const signingKey = await getSigningKey(cfg.s3SecretAccessKey, dateStamp, region);
  const signature = toHex(await hmacSha256(signingKey, stringToSign));

  return {
    uploadUrl: `${url.origin}${url.pathname}?${canonicalQueryString}&X-Amz-Signature=${signature}`,
    publicUrl,
    headers: { "Content-Type": contentType },
    expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
  };
}

export async function putStorageObjectStream(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  body: ReadableStream<Uint8Array> | Uint8Array,
  contentType: string,
  cacheControl?: string,
): Promise<{ url: string; backend: "r2" | "s3" }> {
  const r2 = resolveR2Bucket(env);
  if (r2) {
    await r2.bucket.put(key, body as ReadableStream<Uint8Array> | Uint8Array, {
      httpMetadata: buildSafeR2MediaHttpMetadata(contentType, cacheControl),
    });
    return { url: buildPublicBlobUrl(s3Cfg, key), backend: "r2" };
  }
  if (
    !s3Cfg?.s3Endpoint ||
    !s3Cfg?.s3Bucket ||
    !s3Cfg?.s3AccessKeyId ||
    !s3Cfg?.s3SecretAccessKey
  ) {
    throw new AppError("BAD_REQUEST", 400, "media.storageNotConfigured");
  }
  const bytes =
    body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
  const uploaded = await signAndFetchS3(s3Cfg, "PUT", key, bytes, contentType);
  return { url: uploaded.publicUrl, backend: "s3" };
}

export async function headStorageObject(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  backend?: "r2" | "s3",
): Promise<{ sizeBytes: number; contentType: string | null } | null> {
  if (!backend || backend === "r2") {
    const r2 = resolveR2Bucket(env);
    if (r2) {
      const head = await r2.bucket.head(key);
      if (!head) return null;
      return {
        sizeBytes: typeof head.size === "number" ? head.size : 0,
        contentType: head.httpMetadata?.contentType ?? null,
      };
    }
  }
  if (
    (!backend || backend === "s3") &&
    s3Cfg?.s3Endpoint &&
    s3Cfg?.s3Bucket &&
    s3Cfg?.s3AccessKeyId &&
    s3Cfg?.s3SecretAccessKey
  ) {
    const res = await fetchS3Object(s3Cfg, key, "HEAD");
    if (!res) return null;
    const len = Number.parseInt(res.headers.get("content-length") ?? "", 10);
    return {
      sizeBytes: Number.isFinite(len) && len >= 0 ? len : 0,
      contentType: res.headers.get("content-type"),
    };
  }
  return null;
}

export async function putStorageObject(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  bytes: Uint8Array,
  contentType: string,
  cacheControl?: string,
): Promise<{ url: string; backend: "r2" | "s3" }> {
  const r2 = resolveR2Bucket(env);
  if (r2) {
    await r2.bucket.put(key, bytes, {
      httpMetadata: buildSafeR2MediaHttpMetadata(contentType, cacheControl),
    });
    return { url: buildPublicBlobUrl(s3Cfg, key), backend: "r2" };
  }
  if (
    !s3Cfg?.s3Endpoint ||
    !s3Cfg?.s3Bucket ||
    !s3Cfg?.s3AccessKeyId ||
    !s3Cfg?.s3SecretAccessKey
  ) {
    throw new AppError("BAD_REQUEST", 400, "media.storageNotConfigured");
  }
  const uploaded = await signAndFetchS3(s3Cfg, "PUT", key, bytes, contentType);
  return { url: uploaded.publicUrl, backend: "s3" };
}

export async function deleteStorageObject(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  backend?: string,
): Promise<void> {
  if (!backend || backend === "r2") {
    const r2 = resolveR2Bucket(env);
    if (r2) {
      await r2.bucket.delete(key).catch(() => {});
      return;
    }
  }
  if (
    (!backend || backend === "s3") &&
    s3Cfg?.s3Endpoint &&
    s3Cfg?.s3Bucket &&
    s3Cfg?.s3AccessKeyId &&
    s3Cfg?.s3SecretAccessKey
  ) {
    await signAndFetchS3(s3Cfg, "DELETE", key).catch(() => {});
  }
}

export interface StorageObjectInfo {
  key: string;
  sizeBytes: number;
  lastModified: string | null;
  etag?: string;
  backend: "r2" | "s3";
  url: string;
}

function unescapeXml(raw: string): string {
  return raw
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

function parseS3ListXml(xml: string): {
  objects: Array<{ key: string; size: number; lastModified: string | null; etag?: string }>;
  isTruncated: boolean;
  nextToken?: string;
} {
  const objects: Array<{ key: string; size: number; lastModified: string | null; etag?: string }> =
    [];
  const itemRe = /<Contents>([\s\S]*?)<\/Contents>/g;
  for (const m of xml.matchAll(itemRe)) {
    const block = m[1]!;
    const keyMatch = /<Key>([\s\S]*?)<\/Key>/.exec(block);
    if (!keyMatch?.[1]) continue;
    const sizeMatch = /<Size>(\d+)<\/Size>/.exec(block);
    const modMatch = /<LastModified>([\s\S]*?)<\/LastModified>/.exec(block);
    const etagMatch = /<ETag>([\s\S]*?)<\/ETag>/.exec(block);
    objects.push({
      key: unescapeXml(keyMatch[1]),
      size: sizeMatch?.[1] ? Number.parseInt(sizeMatch[1], 10) || 0 : 0,
      lastModified: modMatch?.[1] ? unescapeXml(modMatch[1]) : null,
      ...(etagMatch?.[1] ? { etag: unescapeXml(etagMatch[1]).replaceAll('"', "") } : {}),
    });
  }
  const truncatedMatch = /<IsTruncated>(true|false)<\/IsTruncated>/i.exec(xml);
  const nextMatch = /<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml);
  return {
    objects,
    isTruncated: truncatedMatch?.[1]?.toLowerCase() === "true",
    nextToken: nextMatch?.[1] ? unescapeXml(nextMatch[1]) : undefined,
  };
}

export async function listStorageObjects(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  options?: { prefix?: string; maxObjects?: number },
): Promise<{
  items: StorageObjectInfo[];
  backend: "r2" | "s3" | "none";
  prefix: string;
  truncated: boolean;
}> {
  const prefix = (options?.prefix ?? "").replace(/^\/+/, "");
  const maxObjects = Math.min(Math.max(1, options?.maxObjects ?? 1000), 5000);
  const r2 = resolveR2Bucket(env);

  if (r2) {
    const items: StorageObjectInfo[] = [];
    let cursor: string | undefined;
    let truncated = false;
    while (items.length < maxObjects) {
      const page = await r2.bucket.list({
        ...(prefix ? { prefix } : {}),
        ...(cursor ? { cursor } : {}),
        limit: Math.min(500, maxObjects - items.length),
      });
      for (const obj of page.objects) {
        items.push({
          key: obj.key,
          sizeBytes: obj.size,
          lastModified: obj.uploaded ? obj.uploaded.toISOString() : null,
          ...(obj.etag ? { etag: obj.etag } : {}),
          backend: "r2",
          url: buildPublicBlobUrl(s3Cfg, obj.key),
        });
      }
      if (!page.truncated || !page.cursor) {
        truncated = false;
        break;
      }
      cursor = page.cursor;
      truncated = true;
    }
    return { items, backend: "r2", prefix, truncated };
  }

  if (s3Cfg?.s3Endpoint && s3Cfg?.s3Bucket && s3Cfg?.s3AccessKeyId && s3Cfg?.s3SecretAccessKey) {
    const items: StorageObjectInfo[] = [];
    let continuationToken: string | undefined;
    let truncated = false;
    while (items.length < maxObjects) {
      const queryParams: Record<string, string> = {
        "list-type": "2",
        "max-keys": String(Math.min(1000, maxObjects - items.length)),
      };
      if (prefix) queryParams.prefix = prefix;
      if (continuationToken) queryParams["continuation-token"] = continuationToken;

      const { response } = await executeSignedS3(
        cfgOrThrow(s3Cfg),
        "GET",
        "",
        undefined,
        undefined,
        queryParams,
      );
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`S3 LIST failed (${response.status}): ${text.slice(0, 200)}`);
      }
      const xml = await response.text();
      const parsed = parseS3ListXml(xml);
      for (const obj of parsed.objects) {
        items.push({
          key: obj.key,
          sizeBytes: obj.size,
          lastModified: obj.lastModified,
          ...(obj.etag ? { etag: obj.etag } : {}),
          backend: "s3",
          url: buildPublicBlobUrl(s3Cfg, obj.key),
        });
      }
      if (!parsed.isTruncated || !parsed.nextToken) {
        truncated = false;
        break;
      }
      continuationToken = parsed.nextToken;
      truncated = true;
    }
    return { items, backend: "s3", prefix, truncated };
  }

  return { items: [], backend: "none", prefix, truncated: false };
}

function cfgOrThrow(cfg: StoredStorageConfig): StoredStorageConfig {
  return cfg;
}

export async function deleteStorageObjectsBatch(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  keys: readonly string[],
  backend?: "r2" | "s3",
): Promise<void> {
  if (keys.length === 0) return;
  if (!backend || backend === "r2") {
    const r2 = resolveR2Bucket(env);
    if (r2) {
      for (let i = 0; i < keys.length; i += 500) {
        await r2.bucket.delete(keys.slice(i, i + 500)).catch(() => {});
      }
      return;
    }
  }
  if (
    (!backend || backend === "s3") &&
    s3Cfg?.s3Endpoint &&
    s3Cfg?.s3Bucket &&
    s3Cfg?.s3AccessKeyId &&
    s3Cfg?.s3SecretAccessKey
  ) {
    for (let i = 0; i < keys.length; i += 8) {
      await Promise.all(
        keys.slice(i, i + 8).map((k) => signAndFetchS3(s3Cfg, "DELETE", k).catch(() => {})),
      );
    }
  }
}

export async function readResponseBytesLimited(
  res: Response,
  maxBytes = MAX_STORAGE_READ_BYTES,
): Promise<Uint8Array | null> {
  const contentLength = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength <= maxBytes ? buf : null;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } catch {
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

export async function getStorageObject(
  env: RinEnv,
  s3Cfg: StoredStorageConfig | null | undefined,
  key: string,
  preferredBackend?: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const r2 = resolveR2Bucket(env);
  if (r2 && preferredBackend !== "s3") {
    const obj = await r2.bucket.get(key);
    if (obj) {
      return {
        bytes: new Uint8Array(await obj.arrayBuffer()),
        contentType: obj.httpMetadata?.contentType ?? "application/octet-stream",
      };
    }
  }
  if (s3Cfg?.s3Endpoint && s3Cfg?.s3Bucket && s3Cfg?.s3AccessKeyId && s3Cfg?.s3SecretAccessKey) {
    const s3Res = await fetchS3Object(s3Cfg, key, "GET").catch(() => null);
    if (s3Res) {
      const bytes = await readResponseBytesLimited(s3Res, MAX_STORAGE_READ_BYTES);
      if (bytes) {
        return {
          bytes,
          contentType:
            s3Res.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream",
        };
      }
    }
  }
  return null;
}
