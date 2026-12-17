import { parseLockedEnvIds, readSetting, resolveModuleStates, SETTING_KEYS } from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { getIsolateCache } from "../isolate-cache.ts";
import { invalidateServerPluginSnapshot } from "../plugin-host.ts";
import type { MiddlewareHandler, RouterContext } from "../router.ts";

const FEATURE_CACHE_TTL_MS = 30_000;

export function invalidateFeatureStatesCache(d1?: D1Database): void {
  invalidateServerPluginSnapshot(d1);
}

export async function getFeatureStates(
  c: RouterContext<ServerEnv>,
): Promise<{ states: Record<string, boolean>; cacheHit: boolean }> {
  const now = Date.now();
  const key = c.env.DB;
  const bucket = getIsolateCache(key);
  const cachedSnap = bucket.snapshot;
  const cachedFeature = bucket.featureStates;
  let states: Record<string, boolean>;
  let cacheHit = false;

  if (cachedSnap && cachedSnap.expiresAt > now) {
    states = cachedSnap.states;
    cacheHit = true;
  } else if (cachedFeature && cachedFeature.expiresAt > now) {
    states = cachedFeature.states;
    cacheHit = true;
  } else {
    const db = c.get("db");
    const parsed = await readSetting<unknown>(db, SETTING_KEYS.MODULES_STATES, {});
    const overrides =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Partial<Record<string, boolean>>)
        : {};
    states = resolveModuleStates(overrides);
    bucket.featureStates = {
      states,
      expiresAt: now + FEATURE_CACHE_TTL_MS,
    };
  }

  const lockedIds = parseLockedEnvIds(c.env.RIN_FORCE_PLUGINS);
  if (lockedIds.size > 0) {
    const merged = { ...states };
    for (const id of lockedIds) {
      merged[id] = true;
    }
    return { states: merged, cacheHit };
  }
  return { states, cacheHit };
}

export async function isModuleActive(
  c: RouterContext<ServerEnv>,
  featureId: string,
  defaultEnabled = false,
  locked = false,
): Promise<boolean> {
  if (locked || parseLockedEnvIds(c.env.RIN_FORCE_PLUGINS).has(featureId)) {
    return true;
  }
  const { states } = await getFeatureStates(c);
  return states[featureId] ?? defaultEnabled;
}

export function requireFeature(
  featureId: string,
  defaultEnabled = false,
  staticLockedIds?: ReadonlySet<string>,
): MiddlewareHandler<ServerEnv> {
  return async (c, next) => {
    if (
      staticLockedIds?.has(featureId) ||
      parseLockedEnvIds(c.env.RIN_FORCE_PLUGINS).has(featureId)
    ) {
      return next();
    }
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
