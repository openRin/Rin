import type { RinEnv } from "./env.ts";

export type { RinEnv };

export interface ResolvedBinding<T> {
  binding: T;
  bindingName: string;
}

export interface DetectedCloudflareBindings {
  r2: { bucket: R2Bucket; bindingName: string } | null;
  kv: ResolvedBinding<KVNamespace> | null;
  queue: ResolvedBinding<Queue<unknown>> | null;
  images: ResolvedBinding<ImagesBinding> | null;
  rateLimiter: ResolvedBinding<RateLimit> | null;
  ai: ResolvedBinding<Ai> | null;
  analyticsEngine: ResolvedBinding<AnalyticsEngineDataset> | null;
}

const PREFERRED_R2_BINDINGS = ["MEDIA_BUCKET", "R2_BUCKET", "R2"] as const;
const PREFERRED_KV_BINDINGS = ["CACHE_KV", "RIN_KV", "KV"] as const;
const PREFERRED_QUEUE_BINDINGS = ["TASK_QUEUE", "RIN_QUEUE", "QUEUE"] as const;
const PREFERRED_IMAGES_BINDINGS = ["IMAGES", "CF_IMAGES", "RIN_IMAGES"] as const;
const PREFERRED_RATE_LIMIT_BINDINGS = ["RATE_LIMITER", "RIN_RATE_LIMITER", "RATE_LIMIT"] as const;
const PREFERRED_AI_BINDINGS = ["AI", "WORKERS_AI", "RIN_AI"] as const;
const PREFERRED_ANALYTICS_ENGINE_BINDINGS = [
  "ANALYTICS_ENGINE",
  "ANALYTICS",
  "RIN_ANALYTICS",
  "AE",
] as const;

const IGNORED_SCAN_BINDINGS = new Set(["DB", "ASSETS"]);

function asObjectRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function hasFunctions(obj: Record<string, unknown>, names: readonly string[]): boolean {
  for (const name of names) {
    if (typeof obj[name] !== "function") return false;
  }
  return true;
}

function hasNoneFunctions(obj: Record<string, unknown>, names: readonly string[]): boolean {
  for (const name of names) {
    if (typeof obj[name] === "function") return false;
  }
  return true;
}

function isPreferredR2Bucket(value: unknown): value is R2Bucket {
  const obj = asObjectRecord(value);
  if (!obj) return false;
  return hasFunctions(obj, ["get", "put", "delete"]) && hasNoneFunctions(obj, ["getWithMetadata"]);
}

function isFullR2Bucket(value: unknown): value is R2Bucket {
  const obj = asObjectRecord(value);
  if (!obj) return false;
  return hasFunctions(obj, ["get", "put", "delete", "head", "list", "createMultipartUpload"]);
}

function isPreferredKvNamespace(value: unknown): value is KVNamespace {
  const obj = asObjectRecord(value);
  if (!obj) return false;
  return (
    hasFunctions(obj, ["get", "put", "delete", "list"]) &&
    hasNoneFunctions(obj, ["head", "createMultipartUpload"])
  );
}

function isFullKvNamespace(value: unknown): value is KVNamespace {
  const obj = asObjectRecord(value);
  if (!obj) return false;
  return (
    hasFunctions(obj, ["get", "put", "delete", "list", "getWithMetadata"]) &&
    hasNoneFunctions(obj, ["head", "createMultipartUpload"])
  );
}

function isPreferredQueue(value: unknown): value is Queue<unknown> {
  const obj = asObjectRecord(value);
  return Boolean(obj && hasFunctions(obj, ["send"]));
}

function isFullQueue(value: unknown): value is Queue<unknown> {
  const obj = asObjectRecord(value);
  return Boolean(obj && hasFunctions(obj, ["send", "sendBatch"]));
}

function isPreferredImagesBinding(value: unknown): value is ImagesBinding {
  const obj = asObjectRecord(value);
  return Boolean(obj && hasFunctions(obj, ["input"]));
}

function isFullImagesBinding(value: unknown): value is ImagesBinding {
  const obj = asObjectRecord(value);
  return Boolean(obj && hasFunctions(obj, ["input", "info"]));
}

function isPreferredRateLimiter(value: unknown): value is RateLimit {
  const obj = asObjectRecord(value);
  if (!obj) return false;
  return hasFunctions(obj, ["limit"]) && hasNoneFunctions(obj, ["fetch", "prepare"]);
}

function isStrictRateLimiter(value: unknown): value is RateLimit {
  const obj = asObjectRecord(value);
  if (!obj) return false;
  return (
    hasFunctions(obj, ["limit"]) &&
    hasNoneFunctions(obj, [
      "fetch",
      "prepare",
      "get",
      "put",
      "send",
      "run",
      "writeDataPoint",
      "input",
    ])
  );
}

function isPreferredWorkersAi(value: unknown): value is Ai {
  const obj = asObjectRecord(value);
  return Boolean(obj && hasFunctions(obj, ["run"]));
}

function isFullWorkersAi(value: unknown): value is Ai {
  const obj = asObjectRecord(value);
  return Boolean(obj && hasFunctions(obj, ["run", "gateway"]));
}

function isAnalyticsEngineDataset(value: unknown): value is AnalyticsEngineDataset {
  const obj = asObjectRecord(value);
  return Boolean(obj && hasFunctions(obj, ["writeDataPoint"]));
}

function resolveBindingByGuard<T>(
  env: RinEnv | undefined,
  preferredNames: readonly string[],
  preferredGuard: (value: unknown) => value is T,
  scanGuard: (value: unknown) => value is T,
): ResolvedBinding<T> | null {
  if (!env || typeof env !== "object") return null;
  const record = env as unknown as Record<string, unknown>;

  for (const name of preferredNames) {
    const candidate = record[name];
    if (preferredGuard(candidate)) {
      return { binding: candidate, bindingName: name };
    }
  }

  for (const [name, candidate] of Object.entries(record)) {
    if (IGNORED_SCAN_BINDINGS.has(name)) continue;
    if (scanGuard(candidate)) {
      return { binding: candidate, bindingName: name };
    }
  }

  return null;
}

/**
 * Detect any R2 bucket bound dynamically in Cloudflare Dashboard without requiring a rebuild.
 */
export function resolveR2Bucket(env: RinEnv): { bucket: R2Bucket; bindingName: string } | null {
  const resolved = resolveBindingByGuard(
    env,
    PREFERRED_R2_BINDINGS,
    isPreferredR2Bucket,
    isFullR2Bucket,
  );
  return resolved ? { bucket: resolved.binding, bindingName: resolved.bindingName } : null;
}

/**
 * Detect any KV namespace bound dynamically in Cloudflare Dashboard without requiring a rebuild.
 */
export function resolveKvNamespace(env: RinEnv): ResolvedBinding<KVNamespace> | null {
  return resolveBindingByGuard(
    env,
    PREFERRED_KV_BINDINGS,
    isPreferredKvNamespace,
    isFullKvNamespace,
  );
}

/**
 * Detect any Queue producer bound dynamically in Cloudflare Dashboard without requiring a rebuild.
 */
export function resolveTaskQueue(env: RinEnv): ResolvedBinding<Queue<unknown>> | null {
  return resolveBindingByGuard(env, PREFERRED_QUEUE_BINDINGS, isPreferredQueue, isFullQueue);
}

/**
 * Detect any Cloudflare Images binding configured dynamically in Cloudflare Dashboard.
 */
export function resolveImagesBinding(env: RinEnv): ResolvedBinding<ImagesBinding> | null {
  return resolveBindingByGuard(
    env,
    PREFERRED_IMAGES_BINDINGS,
    isPreferredImagesBinding,
    isFullImagesBinding,
  );
}

/**
 * Detect any Cloudflare Rate Limiter binding configured dynamically in Cloudflare Dashboard.
 */
export function resolveRateLimiter(env: RinEnv): ResolvedBinding<RateLimit> | null {
  return resolveBindingByGuard(
    env,
    PREFERRED_RATE_LIMIT_BINDINGS,
    isPreferredRateLimiter,
    isStrictRateLimiter,
  );
}

/**
 * Detect any Cloudflare Workers AI binding configured dynamically in Cloudflare Dashboard.
 */
export function resolveWorkersAi(env: RinEnv): ResolvedBinding<Ai> | null {
  return resolveBindingByGuard(env, PREFERRED_AI_BINDINGS, isPreferredWorkersAi, isFullWorkersAi);
}

/**
 * Detect any Cloudflare Analytics Engine dataset binding configured dynamically in Cloudflare Dashboard.
 */
export function resolveAnalyticsEngine(
  env: RinEnv,
): ResolvedBinding<AnalyticsEngineDataset> | null {
  return resolveBindingByGuard(
    env,
    PREFERRED_ANALYTICS_ENGINE_BINDINGS,
    isAnalyticsEngineDataset,
    isAnalyticsEngineDataset,
  );
}

/**
 * Detect all optional Cloudflare bindings in one pass.
 */
export function detectCloudflareBindings(env: RinEnv): DetectedCloudflareBindings {
  return {
    r2: resolveR2Bucket(env),
    kv: resolveKvNamespace(env),
    queue: resolveTaskQueue(env),
    images: resolveImagesBinding(env),
    rateLimiter: resolveRateLimiter(env),
    ai: resolveWorkersAi(env),
    analyticsEngine: resolveAnalyticsEngine(env),
  };
}
