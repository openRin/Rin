import type { StoredStorageConfig } from "./settings-store.ts";

export { resolveR2Bucket } from "./cf-bindings.ts";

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
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

async function sha256Bytes(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  const hash = await crypto.subtle.digest("SHA-256", bytes.buffer as ArrayBuffer);
  return toHex(hash);
}

async function hmacSha256(key: ArrayBuffer | Uint8Array, message: string): Promise<ArrayBuffer> {
  const keyBytes = key instanceof Uint8Array ? (key.buffer as ArrayBuffer) : key;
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
  const kDate = await hmacSha256(encoder.encode(`AWS4${secretKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, "s3");
  return hmacSha256(kService, "aws4_request");
}

export function buildS3Target(
  cfg: StoredStorageConfig,
  objectKey: string,
): { requestUrl: string; publicUrl: string } {
  const baseEndpoint = normalizeHttpUrl(cfg.s3Endpoint);
  const encodedKey = encodeStorageKey(objectKey);
  const ep = new URL(baseEndpoint);
  const epPath = ep.pathname.replace(/\/+$/, "");

  let requestUrl: string;
  if (cfg.s3ForcePathStyle) {
    requestUrl = `${ep.origin}${epPath}/${encodeURIComponent(cfg.s3Bucket.trim())}/${encodedKey}`;
  } else {
    requestUrl = `${ep.protocol}//${cfg.s3Bucket.trim()}.${ep.host}${epPath}/${encodedKey}`;
  }

  const accessHost = normalizeHttpUrl(cfg.s3AccessHost);
  const publicUrl = accessHost ? `${accessHost}/${encodedKey}` : `/blob/${encodedKey}`;
  return { requestUrl, publicUrl };
}

async function executeSignedS3(
  cfg: StoredStorageConfig,
  method: "GET" | "HEAD" | "PUT" | "DELETE",
  objectKey: string,
  body?: Uint8Array,
  contentType?: string,
): Promise<{ response: Response; publicUrl: string }> {
  const { requestUrl, publicUrl } = buildS3Target(cfg, objectKey);
  const url = new URL(requestUrl);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = cfg.s3Region.trim() || "auto";
  const payloadHash = await sha256Bytes(body ?? new Uint8Array(0));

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

  const canonicalRequest = [
    method,
    url.pathname,
    "",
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
    body: body ? (body.buffer as ArrayBuffer) : undefined,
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
