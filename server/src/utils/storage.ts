import { XMLParser } from "fast-xml-parser";
import { path_join } from "./path";
import { buildS3ObjectUrl, createS3Client, putObject as putS3Object } from "./s3";

type StorageTarget =
  | {
      type: "r2";
      bucket: R2Bucket;
      folder: string;
      publicBaseUrl: string;
    }
  | {
      type: "s3";
      env: Env;
      folder: string;
      publicBaseUrl: string;
    };

export type StorageObjectInfo = {
  key: string;
  size: number;
  uploadedAt?: string;
  contentType?: string;
};

function trimTrailingSlash(value: string) {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

export function resolveStorageTarget(env: Env): StorageTarget {
  const folder = env.S3_FOLDER || "";
  const publicBaseUrl = trimTrailingSlash(env.S3_ACCESS_HOST || env.S3_ENDPOINT || "");

  if (env.R2_BUCKET) {
    return {
      type: "r2",
      bucket: env.R2_BUCKET,
      folder,
      publicBaseUrl,
    };
  }

  if (!env.S3_ENDPOINT) {
    throw new Error("S3_ENDPOINT is not defined");
  }
  if (!env.S3_ACCESS_KEY_ID) {
    throw new Error("S3_ACCESS_KEY_ID is not defined");
  }
  if (!env.S3_SECRET_ACCESS_KEY) {
    throw new Error("S3_SECRET_ACCESS_KEY is not defined");
  }
  if (!env.S3_BUCKET) {
    throw new Error("S3_BUCKET is not defined");
  }

  return {
    type: "s3",
    env,
    folder,
    publicBaseUrl,
  };
}

function encodeStorageKey(key: string) {
  return key
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function buildBlobUrl(storageKey: string, baseUrl?: string) {
  const encodedKey = encodeStorageKey(storageKey);
  const path = `/api/blob/${encodedKey}`;

  if (!baseUrl) {
    return path;
  }

  return `${trimTrailingSlash(baseUrl)}${path}`;
}

function createStorageResponse(object: R2ObjectBody | R2Object, body?: BodyInit | null) {
  const headers = new Headers();
  object.writeHttpMetadata(headers);

  if (object.httpEtag) {
    headers.set("ETag", object.httpEtag);
  }

  if (!headers.has("Content-Length")) {
    headers.set("Content-Length", String(object.size));
  }

  if (!headers.has("Last-Modified")) {
    headers.set("Last-Modified", object.uploaded.toUTCString());
  }

  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  }

  if (!headers.has("Access-Control-Allow-Origin")) {
    headers.set("Access-Control-Allow-Origin", "*");
  }

  return new Response(body ?? null, {
    status: 200,
    headers,
  });
}

export async function getStorageObject(env: Env, storageKey: string): Promise<Response | null> {
  if (env.R2_BUCKET) {
    const object = await env.R2_BUCKET.get(storageKey);
    if (!object) {
      return null;
    }
    return createStorageResponse(object, object.body);
  }

  const client = createS3Client(env);
  const response = await client.fetch(buildS3ObjectUrl(env, storageKey), {
    method: "GET",
  });

  if (response.status === 404) {
    return null;
  }

  if (!response.ok) {
    throw new Error(`Failed to fetch storage object: ${response.status} ${response.statusText}`);
  }

  return response;
}

export async function headStorageObject(env: Env, storageKey: string): Promise<Response | null> {
  if (env.R2_BUCKET) {
    const object = await env.R2_BUCKET.head(storageKey);
    if (!object) {
      return null;
    }
    return createStorageResponse(object);
  }

  const client = createS3Client(env);
  const response = await client.fetch(buildS3ObjectUrl(env, storageKey), {
    method: "HEAD",
  });

  if (response.status === 404) {
    return null;
  }

  if (!response.ok) {
    throw new Error(`Failed to inspect storage object: ${response.status} ${response.statusText}`);
  }

  return response;
}

export function getStoragePublicUrl(env: Env, storageKey: string, baseUrl?: string) {
  if (env.S3_ACCESS_HOST) {
    return `${trimTrailingSlash(env.S3_ACCESS_HOST)}/${storageKey}`;
  }

  return buildBlobUrl(storageKey, baseUrl);
}

export async function putStorageObject(
  env: Env,
  key: string,
  body: Blob | ArrayBuffer | Uint8Array | string,
  contentType?: string,
  baseUrl?: string,
) {
  const target = resolveStorageTarget(env);
  const storageKey = path_join(target.folder, key);

  return putStorageObjectAtKey(env, storageKey, body, contentType, baseUrl);
}

export async function putStorageObjectAtKey(
  env: Env,
  storageKey: string,
  body: Blob | ArrayBuffer | Uint8Array | string,
  contentType?: string,
  baseUrl?: string,
) {
  if (env.R2_BUCKET) {
    await env.R2_BUCKET.put(storageKey, body, {
      httpMetadata: contentType ? { contentType } : undefined,
    });
  } else {
    const client = createS3Client(env);
    await putS3Object(client, env, storageKey, body, contentType);
  }

  return {
    key: storageKey,
    url: getStoragePublicUrl(env, storageKey, baseUrl),
  };
}

function buildS3BucketUrl(env: Env): string {
  const endpoint = env.S3_ENDPOINT;
  const bucket = env.S3_BUCKET;

  if (env.S3_FORCE_PATH_STYLE === "true") {
    return path_join(endpoint, bucket);
  }

  const urlObj = new URL(endpoint);
  return `${urlObj.protocol}//${bucket}.${urlObj.host}`;
}

function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) {
    return [];
  }

  return Array.isArray(value) ? value : [value];
}

function parseBoolean(value: unknown): boolean {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    return value.toLowerCase() === "true";
  }

  return false;
}

function parseS3ListResult(xml: string): {
  objects: StorageObjectInfo[];
  truncated: boolean;
  cursor?: string;
} {
  const parser = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: true,
  });

  const parsed = parser.parse(xml) as Record<string, any>;
  const root = (parsed?.ListBucketResult ?? parsed ?? {}) as Record<string, any>;

  const contents = toArray<Record<string, any>>(root.Contents);
  const objects: StorageObjectInfo[] = [];

  for (const item of contents) {
    const key = item?.Key;
    if (typeof key !== "string" || key.length === 0) {
      continue;
    }

    const size = Number(item?.Size ?? 0);
    const lastModified = item?.LastModified;

    objects.push({
      key,
      size: Number.isFinite(size) ? size : 0,
      uploadedAt: typeof lastModified === "string" ? lastModified : undefined,
    });
  }

  const truncated = parseBoolean(root.IsTruncated);
  const cursor = typeof root.NextContinuationToken === "string" ? root.NextContinuationToken : undefined;

  return {
    objects,
    truncated,
    cursor: truncated ? cursor : undefined,
  };
}

export async function listStorageObjects(
  env: Env,
  options?: { prefix?: string; cursor?: string; limit?: number },
): Promise<{ objects: StorageObjectInfo[]; truncated: boolean; cursor?: string }> {
  const prefix = options?.prefix ?? "";
  const cursor = options?.cursor;
  const limit = options?.limit ?? 1000;

  if (env.R2_BUCKET) {
    const result = await env.R2_BUCKET.list({
      prefix,
      cursor,
      limit,
      include: ["httpMetadata"],
    });

    const objects: StorageObjectInfo[] = (result.objects ?? []).map((object) => ({
      key: object.key,
      size: object.size ?? 0,
      uploadedAt: object.uploaded ? new Date(object.uploaded).toISOString() : undefined,
      contentType: object.httpMetadata?.contentType,
    }));

    return {
      objects,
      truncated: Boolean(result.truncated),
      cursor: result.truncated ? result.cursor : undefined,
    };
  }

  const client = createS3Client(env);
  const url = new URL(buildS3BucketUrl(env));
  url.searchParams.set("list-type", "2");
  if (prefix) {
    url.searchParams.set("prefix", prefix);
  }
  url.searchParams.set("max-keys", String(limit));
  if (cursor) {
    url.searchParams.set("continuation-token", cursor);
  }

  const response = await client.fetch(url.toString(), {
    method: "GET",
  });

  if (!response.ok) {
    throw new Error(`Failed to list storage objects: ${response.status} ${response.statusText}`);
  }

  const xml = await response.text();

  return parseS3ListResult(xml);
}

export async function deleteStorageObject(env: Env, storageKey: string): Promise<void> {
  if (env.R2_BUCKET) {
    await env.R2_BUCKET.delete(storageKey);
    return;
  }

  const client = createS3Client(env);
  const response = await client.fetch(buildS3ObjectUrl(env, storageKey), {
    method: "DELETE",
  });

  if (response.status !== 200 && response.status !== 204) {
    throw new Error(`Failed to delete storage object: ${response.status} ${response.statusText}`);
  }
}
