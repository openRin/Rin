import { resolveR2Bucket } from "../cf-bindings.ts";
import type { RinEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import type { StoredStorageConfig } from "../settings-store.ts";
import { buildPublicBlobUrl, buildSafeR2MediaHttpMetadata } from "./headers.ts";
import { fetchS3Object, signAndFetchS3 } from "./s3-signing.ts";

const MAX_STORAGE_READ_BYTES = 10 * 1024 * 1024;

function hasS3Config(cfg: StoredStorageConfig | null | undefined): cfg is StoredStorageConfig {
  return Boolean(cfg?.s3Endpoint && cfg?.s3Bucket && cfg?.s3AccessKeyId && cfg?.s3SecretAccessKey);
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
  if (!hasS3Config(s3Cfg)) {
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
  if ((!backend || backend === "s3") && hasS3Config(s3Cfg)) {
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
  if (!hasS3Config(s3Cfg)) {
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
  if ((!backend || backend === "s3") && hasS3Config(s3Cfg)) {
    await signAndFetchS3(s3Cfg, "DELETE", key).catch(() => {});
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
  if (hasS3Config(s3Cfg)) {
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
