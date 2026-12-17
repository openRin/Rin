import type { RinEnv } from "./env.ts";

export type { RinEnv } from "./env.ts";

export interface ResolvedBinding<T> {
  binding: T;
  bindingName: string;
}

export interface DetectedCloudflareBindings {
  r2: { bucket: R2Bucket; bindingName: string } | null;
  queue: ResolvedBinding<Queue<unknown>> | null;
  images: ResolvedBinding<ImagesBinding> | null;
  rateLimiter: ResolvedBinding<RateLimit> | null;
  ai: ResolvedBinding<Ai> | null;
  analyticsEngine: ResolvedBinding<AnalyticsEngineDataset> | null;
  email: ResolvedBinding<SendEmail> | null;
}

const PREFERRED_R2_BINDINGS = ["MEDIA_BUCKET", "R2_BUCKET", "R2"] as const;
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
const PREFERRED_EMAIL_BINDINGS = ["EMAIL", "SEND_EMAIL", "CF_EMAIL", "RIN_EMAIL"] as const;

const PREFERRED_SECONDARY_D1_BINDINGS = [
  "DB_TARGET",
  "TARGET_DB",
  "MIGRATION_DB",
  "NEW_DB",
  "DB_NEW",
  "DB_SECONDARY",
] as const;
const PREFERRED_MIRROR_R2_BINDINGS = ["SITE_BUCKET", "MIRROR_BUCKET"] as const;
const IGNORED_SCAN_BINDINGS = new Set(["DB", "ASSETS", "SITE_BUCKET", "MIRROR_BUCKET"]);
const FALLBACK_PRIMARY_D1_ALIAS = Symbol("rin.fallbackPrimaryD1Alias");

const EMPTY_DETECTED_BINDINGS: DetectedCloudflareBindings = {
  r2: null,
  queue: null,
  images: null,
  rateLimiter: null,
  ai: null,
  analyticsEngine: null,
  email: null,
};

const detectedBindingsCache = new WeakMap<object, DetectedCloudflareBindings>();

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

function isSendEmailBinding(value: unknown): value is SendEmail {
  const obj = asObjectRecord(value);
  if (!obj) return false;
  return (
    hasFunctions(obj, ["send"]) &&
    hasNoneFunctions(obj, [
      "sendBatch",
      "fetch",
      "prepare",
      "get",
      "put",
      "run",
      "limit",
      "writeDataPoint",
      "input",
    ])
  );
}

function isD1DatabaseBinding(value: unknown): value is D1Database {
  const obj = asObjectRecord(value);
  if (!obj) return false;
  return (
    hasFunctions(obj, ["prepare", "batch"]) &&
    hasNoneFunctions(obj, [
      "get",
      "put",
      "send",
      "limit",
      "run",
      "writeDataPoint",
      "input",
      "fetch",
    ])
  );
}

function pickPreferred<T>(
  record: Record<string, unknown>,
  preferredNames: readonly string[],
  guard: (value: unknown) => value is T,
): ResolvedBinding<T> | null {
  for (const name of preferredNames) {
    const candidate = record[name];
    if (guard(candidate)) {
      return { binding: candidate, bindingName: name };
    }
  }
  return null;
}

function detectAllBindingsUncached(env: RinEnv): DetectedCloudflareBindings {
  const record = env as unknown as Record<string, unknown>;

  const preferredR2 = pickPreferred(record, PREFERRED_R2_BINDINGS, isPreferredR2Bucket);
  let r2: { bucket: R2Bucket; bindingName: string } | null = preferredR2
    ? { bucket: preferredR2.binding, bindingName: preferredR2.bindingName }
    : null;
  let queue = pickPreferred(record, PREFERRED_QUEUE_BINDINGS, isPreferredQueue);
  let images = pickPreferred(record, PREFERRED_IMAGES_BINDINGS, isPreferredImagesBinding);
  let rateLimiter = pickPreferred(record, PREFERRED_RATE_LIMIT_BINDINGS, isPreferredRateLimiter);
  let ai = pickPreferred(record, PREFERRED_AI_BINDINGS, isPreferredWorkersAi);
  let analyticsEngine = pickPreferred(
    record,
    PREFERRED_ANALYTICS_ENGINE_BINDINGS,
    isAnalyticsEngineDataset,
  );
  const email = pickPreferred(record, PREFERRED_EMAIL_BINDINGS, isSendEmailBinding);

  if (r2 && queue && images && rateLimiter && ai && analyticsEngine && email) {
    return { r2, queue, images, rateLimiter, ai, analyticsEngine, email };
  }

  for (const name in record) {
    if (!Object.hasOwn(record, name) || IGNORED_SCAN_BINDINGS.has(name)) continue;
    const candidate = record[name];
    if (!candidate || typeof candidate !== "object") continue;

    if (!r2 && isFullR2Bucket(candidate)) {
      r2 = { bucket: candidate, bindingName: name };
    } else if (!queue && isFullQueue(candidate)) {
      queue = { binding: candidate, bindingName: name };
    } else if (!images && isFullImagesBinding(candidate)) {
      images = { binding: candidate, bindingName: name };
    } else if (!rateLimiter && isStrictRateLimiter(candidate)) {
      rateLimiter = { binding: candidate, bindingName: name };
    } else if (!ai && isFullWorkersAi(candidate)) {
      ai = { binding: candidate, bindingName: name };
    } else if (!analyticsEngine && isAnalyticsEngineDataset(candidate)) {
      analyticsEngine = { binding: candidate, bindingName: name };
    }

    if (r2 && queue && images && rateLimiter && ai && analyticsEngine) {
      break;
    }
  }

  return { r2, queue, images, rateLimiter, ai, analyticsEngine, email };
}

export interface ResolvedD1Binding extends ResolvedBinding<D1Database> {
  isPrimary: boolean;
}

/**
 * Detect all D1 database bindings on `env`, placing primary `DB` first, then preferred
 * secondary names, then any remaining D1-compatible bindings sorted alphabetically.
 */
export function resolveAllD1Bindings(env: RinEnv): ResolvedD1Binding[] {
  if (!env || typeof env !== "object") {
    return [];
  }
  const record = env as unknown as Record<string, unknown>;
  const isFallbackAlias =
    (env as unknown as Record<symbol, unknown>)[FALLBACK_PRIMARY_D1_ALIAS] === true;
  const seen = new Set<string>();
  const results: ResolvedD1Binding[] = [];

  if (!isFallbackAlias && isD1DatabaseBinding(record.DB)) {
    seen.add("DB");
    results.push({ binding: record.DB, bindingName: "DB", isPrimary: true });
  }

  for (const name of PREFERRED_SECONDARY_D1_BINDINGS) {
    if (seen.has(name)) continue;
    const candidate = record[name];
    if (isD1DatabaseBinding(candidate)) {
      seen.add(name);
      results.push({ binding: candidate, bindingName: name, isPrimary: false });
    }
  }

  const extraNames: string[] = [];
  for (const name in record) {
    if (!Object.hasOwn(record, name) || seen.has(name)) continue;
    if (isD1DatabaseBinding(record[name])) {
      extraNames.push(name);
    }
  }
  extraNames.sort();
  for (const name of extraNames) {
    results.push({
      binding: record[name] as D1Database,
      bindingName: name,
      isPrimary: false,
    });
  }

  return results;
}

/**
 * Resolve the primary D1 binding (`DB` if bound, otherwise the first detected D1 binding).
 */
export function resolvePrimaryD1(env: RinEnv): ResolvedD1Binding | null {
  if (!env || typeof env !== "object") {
    return null;
  }
  const isFallbackAlias =
    (env as unknown as Record<symbol, unknown>)[FALLBACK_PRIMARY_D1_ALIAS] === true;
  const record = env as unknown as Record<string, unknown>;
  if (!isFallbackAlias && isD1DatabaseBinding(record.DB)) {
    return { binding: record.DB, bindingName: "DB", isPrimary: true };
  }
  return resolveAllD1Bindings(env)[0] ?? null;
}

/**
 * When `env.DB` is unbound (e.g. during post-migration cutover before renaming `DB_TARGET` to `DB`),
 * return a lightweight Proxy that aliases `env.DB` to the first detected D1 binding while preserving
 * `resolveAllD1Bindings` accuracy.
 */
export function normalizePrimaryD1Env(env: RinEnv): RinEnv {
  if (!env || typeof env !== "object") {
    return env;
  }
  const record = env as unknown as Record<string, unknown>;
  if (isD1DatabaseBinding(record.DB)) {
    return env;
  }
  const primary = resolveAllD1Bindings(env)[0];
  if (!primary) {
    return env;
  }
  return new Proxy(env, {
    get(target, prop) {
      if (prop === FALLBACK_PRIMARY_D1_ALIAS) return true;
      if (prop === "DB") return primary.binding;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    has(target, prop) {
      return prop === "DB" || Reflect.has(target, prop);
    },
  });
}

/**
 * Detect a dedicated R2 bucket for static write-through site mirroring (`SITE_BUCKET` or `MIRROR_BUCKET`).
 * Intentionally opt-in and isolated from `resolveR2Bucket` so media storage is never mixed with site HTML.
 */
export function resolveMirrorBucket(env: RinEnv): { bucket: R2Bucket; bindingName: string } | null {
  if (!env || typeof env !== "object") {
    return null;
  }
  const resolved = pickPreferred(
    env as unknown as Record<string, unknown>,
    PREFERRED_MIRROR_R2_BINDINGS,
    isPreferredR2Bucket,
  );
  if (!resolved) {
    return null;
  }
  const media = resolveR2Bucket(env);
  if (media && media.bucket === resolved.binding) {
    return null;
  }
  return { bucket: resolved.binding, bindingName: resolved.bindingName };
}

/**
 * Detect any R2 bucket bound dynamically in Cloudflare Dashboard without requiring a rebuild.
 */
export function resolveR2Bucket(env: RinEnv): { bucket: R2Bucket; bindingName: string } | null {
  return detectCloudflareBindings(env).r2;
}

/**
 * Detect any Queue producer bound dynamically in Cloudflare Dashboard without requiring a rebuild.
 */
export function resolveTaskQueue(env: RinEnv): ResolvedBinding<Queue<unknown>> | null {
  return detectCloudflareBindings(env).queue;
}

/**
 * Detect any Cloudflare Images binding configured dynamically in Cloudflare Dashboard.
 */
export function resolveImagesBinding(env: RinEnv): ResolvedBinding<ImagesBinding> | null {
  return detectCloudflareBindings(env).images;
}

/**
 * Detect any Cloudflare Rate Limiter binding configured dynamically in Cloudflare Dashboard.
 */
export function resolveRateLimiter(env: RinEnv): ResolvedBinding<RateLimit> | null {
  return detectCloudflareBindings(env).rateLimiter;
}

/**
 * Detect any Cloudflare Workers AI binding configured dynamically in Cloudflare Dashboard.
 */
export function resolveWorkersAi(env: RinEnv): ResolvedBinding<Ai> | null {
  return detectCloudflareBindings(env).ai;
}

/**
 * Detect any Cloudflare Analytics Engine dataset binding configured dynamically in Cloudflare Dashboard.
 */
export function resolveAnalyticsEngine(
  env: RinEnv,
): ResolvedBinding<AnalyticsEngineDataset> | null {
  return detectCloudflareBindings(env).analyticsEngine;
}

/**
 * Detect any Cloudflare Email Sending (`send_email`) binding configured in Cloudflare Dashboard.
 */
export function resolveEmailBinding(env: RinEnv): ResolvedBinding<SendEmail> | null {
  return detectCloudflareBindings(env).email;
}

/**
 * Detect all optional Cloudflare bindings in a single pass, cached per `env` reference via WeakMap.
 */
export function detectCloudflareBindings(env: RinEnv): DetectedCloudflareBindings {
  if (!env || typeof env !== "object") {
    return EMPTY_DETECTED_BINDINGS;
  }
  const cached = detectedBindingsCache.get(env);
  if (cached) {
    return cached;
  }
  const detected = detectAllBindingsUncached(env);
  detectedBindingsCache.set(env, detected);
  return detected;
}

export {
  type AnalyticsEngineEventInput,
  writeAnalyticsEnginePoint,
} from "./analytics-engine.ts";
