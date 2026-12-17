import { Buffer } from "node:buffer";
import type { StoredStorageConfig } from "../settings-store.ts";
import { encodeStorageKey, normalizeHttpUrl } from "./headers.ts";

const encoder = new TextEncoder();
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const MAX_SIGNING_KEY_CACHE = 16;
const signingKeyCache = new Map<string, ArrayBuffer>();

function toHex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");
}

function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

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

  const baseUrl = cfg.s3ForcePathStyle
    ? `${ep.origin}${epPath}/${encodeURIComponent(cfg.s3Bucket.trim())}${encodedKey ? `/${encodedKey}` : ""}`
    : `${ep.protocol}//${cfg.s3Bucket.trim()}.${ep.host}${epPath}/${encodedKey}`;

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

export async function executeSignedS3(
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
