import { resolveR2Bucket } from "../cf-bindings.ts";
import type { RinEnv } from "../env.ts";
import type { StoredStorageConfig } from "../settings-store.ts";
import { buildPublicBlobUrl } from "./headers.ts";
import { executeSignedS3, signAndFetchS3 } from "./s3-signing.ts";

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
        s3Cfg,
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
