import type {
  EdgeEnvBindings,
  EdgeR2Bucket,
  EdgeR2ListResult,
  EdgeR2Object,
  EdgeR2ObjectBody,
} from "./types.ts";

function isR2BucketLike(value: unknown): value is EdgeR2Bucket {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.get === "function" &&
    typeof rec.put === "function" &&
    typeof rec.delete === "function" &&
    typeof rec.list === "function"
  );
}

export function resolveR2Binding(
  env: EdgeEnvBindings | undefined,
  preferredNames: readonly string[] = ["R2", "MIRROR_R2", "MEDIA_BUCKET"],
): EdgeR2Bucket | null {
  if (!env) return null;
  for (const name of preferredNames) {
    const candidate = env[name];
    if (isR2BucketLike(candidate)) return candidate;
  }
  for (const value of Object.values(env)) {
    if (isR2BucketLike(value)) return value;
  }
  return null;
}

export class EdgeBlobDriver {
  private readonly bucket: EdgeR2Bucket | null;

  constructor(bucket: EdgeR2Bucket | null) {
    this.bucket = bucket;
  }

  static fromEnv(
    env: EdgeEnvBindings | undefined,
    preferredNames?: readonly string[],
  ): EdgeBlobDriver {
    return new EdgeBlobDriver(resolveR2Binding(env, preferredNames));
  }

  get available(): boolean {
    return this.bucket !== null;
  }

  get raw(): EdgeR2Bucket | null {
    return this.bucket;
  }

  async put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | string | Blob | null,
    options?: {
      httpMetadata?: { contentType?: string; cacheControl?: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<EdgeR2Object | null> {
    if (!this.bucket) return null;
    return this.bucket.put(key, value, options);
  }

  async get(key: string): Promise<EdgeR2ObjectBody | null> {
    if (!this.bucket) return null;
    return this.bucket.get(key);
  }

  async head(key: string): Promise<EdgeR2Object | null> {
    if (!this.bucket) return null;
    return this.bucket.head(key);
  }

  async delete(keys: string | string[]): Promise<void> {
    if (!this.bucket) return;
    await this.bucket.delete(keys);
  }

  async list(options?: {
    prefix?: string;
    limit?: number;
    cursor?: string;
  }): Promise<EdgeR2ListResult> {
    if (!this.bucket) {
      return { objects: [], truncated: false };
    }
    return this.bucket.list(options);
  }
}
