import type { StoredStorageConfig } from "./routes/admin-settings.ts";

const encoder = new TextEncoder();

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

function buildS3Target(
  cfg: StoredStorageConfig,
  objectKey: string,
): { requestUrl: string; publicUrl: string } {
  const baseEndpoint = cfg.s3Endpoint.replace(/\/+$/, "");
  const cleanKey = objectKey.replace(/^\/+/, "");
  const ep = new URL(baseEndpoint);

  let requestUrl: string;
  if (cfg.s3ForcePathStyle) {
    requestUrl = `${ep.origin}${ep.pathname.replace(/\/+$/, "")}/${cfg.s3Bucket}/${cleanKey}`;
  } else {
    requestUrl = `${ep.protocol}//${cfg.s3Bucket}.${ep.host}/${cleanKey}`;
  }

  const accessHost = cfg.s3AccessHost.replace(/\/+$/, "");
  const publicUrl = accessHost ? `${accessHost}/${cleanKey}` : requestUrl;
  return { requestUrl, publicUrl };
}

export async function signAndFetchS3(
  cfg: StoredStorageConfig,
  method: "PUT" | "DELETE",
  objectKey: string,
  body?: Uint8Array,
  contentType?: string,
): Promise<{ publicUrl: string }> {
  const { requestUrl, publicUrl } = buildS3Target(cfg, objectKey);
  const url = new URL(requestUrl);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = cfg.s3Region || "auto";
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
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.s3AccessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const fetchHeaders = new Headers({
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    Authorization: authorization,
  });
  if (contentType) {
    fetchHeaders.set("Content-Type", contentType);
  }

  const res = await fetch(url.toString(), {
    method,
    headers: fetchHeaders,
    body: body ? (body.buffer as ArrayBuffer) : undefined,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`S3 ${method} failed (${res.status}): ${text.slice(0, 200)}`);
  }

  return { publicUrl };
}
