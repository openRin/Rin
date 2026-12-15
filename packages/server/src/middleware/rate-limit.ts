import { resolveRateLimiter } from "../cf-bindings.ts";
import type { RinEnv, ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import type { MiddlewareHandler, RouterContext } from "../router.ts";

export interface RateLimitOptions {
  scope: string;
  limit: number;
  windowSec?: number;
  skipAdmin?: boolean;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  backend: "cf-rate-limiter" | "memory-fallback";
  retryAfterSec: number;
}

interface MemoryBucket {
  count: number;
  resetAt: number;
}

const MAX_MEMORY_BUCKETS = 2048;
const memoryBuckets = new Map<string, MemoryBucket>();

export function resetFallbackRateLimiter(): void {
  memoryBuckets.clear();
}

function resolveClientKey(c: RouterContext<ServerEnv>): string {
  const cfIp = c.req.header("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 64);
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded.slice(0, 64);
  return "anon";
}

function checkMemoryRateLimit(
  bucketKey: string,
  limit: number,
  windowSec: number,
): RateLimitCheckResult {
  const now = Date.now();
  const windowMs = windowSec * 1000;
  const existing = memoryBuckets.get(bucketKey);

  if (!existing || existing.resetAt <= now) {
    if (memoryBuckets.size >= MAX_MEMORY_BUCKETS) {
      for (const [k, entry] of memoryBuckets.entries()) {
        if (entry.resetAt <= now) {
          memoryBuckets.delete(k);
        }
        if (memoryBuckets.size < MAX_MEMORY_BUCKETS) break;
      }
      if (memoryBuckets.size >= MAX_MEMORY_BUCKETS) {
        const oldestKey = memoryBuckets.keys().next().value;
        if (oldestKey !== undefined) {
          memoryBuckets.delete(oldestKey);
        }
      }
    }
    memoryBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, backend: "memory-fallback", retryAfterSec: windowSec };
  }

  if (existing.count >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, backend: "memory-fallback", retryAfterSec };
  }

  existing.count += 1;
  return { allowed: true, backend: "memory-fallback", retryAfterSec: windowSec };
}

export async function checkRateLimit(
  env: RinEnv,
  options: { scope: string; key: string; limit: number; windowSec: number },
): Promise<RateLimitCheckResult> {
  const bucketKey = `${options.scope}:${options.key}`;
  const limiter = resolveRateLimiter(env);

  if (limiter) {
    try {
      const outcome = await limiter.binding.limit({ key: bucketKey });
      return {
        allowed: outcome.success,
        backend: "cf-rate-limiter",
        retryAfterSec: options.windowSec,
      };
    } catch (err) {
      console.warn(
        `Rate limiter binding "${limiter.bindingName}" failed, falling back to memory limiter:`,
        err,
      );
    }
  }

  return checkMemoryRateLimit(bucketKey, options.limit, options.windowSec);
}

/**
 * Rate-limit middleware backed by Cloudflare Rate Limiting binding when bound,
 * with automatic per-isolate memory fallback.
 */
export function rateLimit(options: RateLimitOptions): MiddlewareHandler<ServerEnv> {
  const windowSec = Math.max(1, options.windowSec ?? 60);

  return async (c, next) => {
    if (options.skipAdmin && c.get("user")?.role === "admin") {
      await next();
      return;
    }

    const result = await checkRateLimit(c.env, {
      scope: options.scope,
      key: resolveClientKey(c),
      limit: options.limit,
      windowSec,
    });

    c.header("X-Rin-RateLimit-Backend", result.backend);

    if (!result.allowed) {
      c.header("Retry-After", String(result.retryAfterSec));
      throw new AppError("RATE_LIMITED", 429, "common.rateLimited");
    }

    await next();
  };
}
