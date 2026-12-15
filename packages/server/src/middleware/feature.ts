import { resolveModuleStates, SETTING_KEYS } from "@rin/core";
import { siteSettings } from "@rin/db";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";

const FEATURE_CACHE_TTL_MS = 30_000;
let featureStatesCache = new WeakMap<
  D1Database,
  { states: Record<string, boolean>; expiresAt: number }
>();

export function invalidateFeatureStatesCache(d1?: D1Database): void {
  if (d1) {
    featureStatesCache.delete(d1);
    return;
  }
  featureStatesCache = new WeakMap();
}

async function getFeatureStates(
  c: Parameters<MiddlewareHandler<ServerEnv>>[0],
): Promise<{ states: Record<string, boolean>; cacheHit: boolean }> {
  const now = Date.now();
  const key = c.env.DB;
  const cached = featureStatesCache.get(key);
  if (cached && cached.expiresAt > now) {
    return { states: cached.states, cacheHit: true };
  }

  const db = c.get("db");
  const rows = await db
    .select({ valueJson: siteSettings.valueJson })
    .from(siteSettings)
    .where(eq(siteSettings.key, SETTING_KEYS.MODULES_STATES))
    .limit(1);

  let overrides: Partial<Record<string, boolean>> = {};
  const raw = rows[0]?.valueJson;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        overrides = parsed as Partial<Record<string, boolean>>;
      }
    } catch {
      overrides = {};
    }
  }

  const states = resolveModuleStates(overrides);
  featureStatesCache.set(key, { states, expiresAt: now + FEATURE_CACHE_TTL_MS });
  return { states, cacheHit: false };
}

export function requireFeature(
  featureId: string,
  defaultEnabled = false,
): MiddlewareHandler<ServerEnv> {
  return async (c, next) => {
    const endTiming = c.get("timing")?.start("feature");
    const { states, cacheHit } = await getFeatureStates(c);
    endTiming?.(cacheHit ? "cache-hit" : "db");
    const enabled = states[featureId] ?? defaultEnabled;
    if (!enabled) {
      throw new AppError("MODULE_DISABLED", 403, "common.moduleDisabled", {
        params: { featureId },
      });
    }
    return next();
  };
}
