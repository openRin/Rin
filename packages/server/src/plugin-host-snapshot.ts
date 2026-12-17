import type { FeatureManifest } from "@openrin/contracts";
import { parseLockedModuleIds, resolveBundledModuleStates, SETTING_KEYS } from "@openrin/core";
import type { BundledMigration } from "@openrin/db/migrations";
import type { ReconcilePluginEntry } from "@openrin/plugin-kernel";
import type { PluginConfigSchema } from "@openrin/plugin-kernel/schema";
import type { PluginMigration, ServerPluginDefinition } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "./env.ts";
import {
  type CachedReconcileSnapshot,
  getIsolateCache,
  invalidateIsolateCache,
  type PluginSnapshotSlot,
} from "./isolate-cache.ts";
import type { ServerPluginHost } from "./plugin-host.ts";
import type { Router } from "./router.ts";

export interface AotPluginDispatch {
  readonly resolveRoutePluginIds: (path: string) => readonly string[];
  readonly eventSubscribers: Readonly<Record<string, readonly string[]>>;
  readonly cronPluginIds: readonly string[];
  readonly queuePluginIds: readonly string[];
  readonly emailPluginIds?: readonly string[];
  readonly alwaysActivePluginIds?: readonly string[];
  readonly isPublicReadPath?: (path: string) => boolean;
}

export interface RegisteredServerPluginEntry extends ReconcilePluginEntry {
  readonly manifest: FeatureManifest;
  readonly load: () => ServerPluginDefinition | Promise<ServerPluginDefinition>;
  readonly loadConfigSchema?: () => PluginConfigSchema | Promise<PluginConfigSchema>;
  readonly migrations?: readonly PluginMigration[];
}

const SNAPSHOT_TTL_MS = 30_000;

export function invalidateServerPluginSnapshot(d1?: D1Database): void {
  if (d1) {
    delete getIsolateCache(d1).pluginSnapshot;
    return;
  }
  invalidateIsolateCache();
}

export function buildSnapshotFromSettingsMap(
  manifests: readonly FeatureManifest[],
  byKey: ReadonlyMap<string, string>,
  forcedRawEnv?: string,
): CachedReconcileSnapshot {
  const lockedSet = parseLockedModuleIds(forcedRawEnv, manifests);
  let overrides: Partial<Record<string, boolean>> = {};
  let configs: Record<string, Record<string, unknown>> = {};
  let epoch = 1;
  try {
    const rawStates = byKey.get(SETTING_KEYS.MODULES_STATES);
    if (rawStates) {
      const parsed = JSON.parse(rawStates);
      if (parsed && typeof parsed === "object") {
        overrides = parsed as Partial<Record<string, boolean>>;
      }
    }
    const rawConfigs = byKey.get(SETTING_KEYS.PLUGIN_CONFIGS);
    if (rawConfigs) {
      const parsed = JSON.parse(rawConfigs);
      if (parsed && typeof parsed === "object") {
        configs = parsed as Record<string, Record<string, unknown>>;
      }
    }
    const rawEpoch = byKey.get(SETTING_KEYS.CACHE_EPOCH);
    if (rawEpoch !== undefined) {
      const parsed = JSON.parse(rawEpoch);
      if (Number.isFinite(Number(parsed))) epoch = Number(parsed);
    }
  } catch {
    // Ignore malformed JSON row
  }
  const states = resolveBundledModuleStates(overrides, manifests, lockedSet);
  return { states, configs, epoch, expiresAt: Date.now() + SNAPSHOT_TTL_MS };
}

export function primePluginSnapshotSlot(
  cacheKey: D1Database,
  forcedEnv: string | undefined,
  manifests: readonly FeatureManifest[],
  byKey: ReadonlyMap<string, string>,
): Record<string, Record<string, unknown>> | null {
  const bucket = getIsolateCache(cacheKey);
  const current = bucket.pluginSnapshot;
  if (
    current &&
    current.forcedEnv === forcedEnv &&
    current.value &&
    current.value.expiresAt > Date.now()
  ) {
    return null;
  }
  const snap = buildSnapshotFromSettingsMap(manifests, byKey, forcedEnv);
  bucket.pluginSnapshot = { forcedEnv, value: snap };
  return snap.configs;
}

export async function readServerPluginSnapshot(
  db: D1Database,
  manifests: readonly FeatureManifest[],
  forcedRawEnv?: string,
): Promise<CachedReconcileSnapshot> {
  const lockedSet = parseLockedModuleIds(forcedRawEnv, manifests);
  let overrides: Partial<Record<string, boolean>> = {};
  let configs: Record<string, Record<string, unknown>> = {};
  let epoch = 1;

  try {
    const res = await db
      .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?, ?)")
      .bind(SETTING_KEYS.MODULES_STATES, SETTING_KEYS.PLUGIN_CONFIGS, SETTING_KEYS.CACHE_EPOCH)
      .all<{ key: string; value_json: string }>();

    for (const row of res.results ?? []) {
      try {
        const parsed = JSON.parse(row.value_json);
        if (row.key === SETTING_KEYS.MODULES_STATES && parsed && typeof parsed === "object") {
          overrides = parsed as Partial<Record<string, boolean>>;
        } else if (
          row.key === SETTING_KEYS.PLUGIN_CONFIGS &&
          parsed &&
          typeof parsed === "object"
        ) {
          configs = parsed as Record<string, Record<string, unknown>>;
        } else if (row.key === SETTING_KEYS.CACHE_EPOCH && Number.isFinite(Number(parsed))) {
          epoch = Number(parsed);
        }
      } catch {
        // Ignore malformed JSON row
      }
    }
  } catch {
    // Uninitialized DB (before migrations) uses default states cleanly
  }

  const states = resolveBundledModuleStates(overrides, manifests, lockedSet);
  return { states, configs, epoch, expiresAt: Date.now() + SNAPSHOT_TTL_MS };
}

export async function getOrLoadServerPluginSnapshot(
  env: RinEnv,
  db: D1Database,
  cacheKey: D1Database,
  manifests: readonly FeatureManifest[],
): Promise<CachedReconcileSnapshot> {
  const now = Date.now();
  const forcedEnv = env.RIN_FORCE_PLUGINS;
  const bucket = getIsolateCache(cacheKey);
  const current = bucket.pluginSnapshot;

  if (current && current.forcedEnv === forcedEnv) {
    if (current.value && current.value.expiresAt > now) return current.value;
    if (current.pending) return current.pending;
  }

  const slot: PluginSnapshotSlot = { forcedEnv };
  const pending = readServerPluginSnapshot(db, manifests, forcedEnv).then(
    (snap) => {
      if (bucket.pluginSnapshot === slot) {
        slot.value = snap;
        slot.pending = undefined;
        return snap;
      }
      const newer = bucket.pluginSnapshot;
      if (newer && newer.forcedEnv === forcedEnv) {
        if (newer.value && newer.value.expiresAt > Date.now()) return newer.value;
        if (newer.pending) return newer.pending;
      }
      return snap;
    },
    (err) => {
      if (bucket.pluginSnapshot === slot) {
        delete bucket.pluginSnapshot;
      }
      throw err;
    },
  );
  slot.pending = pending;
  bucket.pluginSnapshot = slot;
  return pending;
}

export function collectPluginMigrations(
  entries: Iterable<RegisteredServerPluginEntry>,
): BundledMigration[] {
  const out: BundledMigration[] = [];
  for (const entry of entries) {
    for (const mig of entry.migrations ?? []) {
      out.push({
        name: `plugin:${entry.id}:${mig.name}`,
        sql: mig.sql,
        pluginId: entry.id,
        ownedTables: mig.ownedTables,
      });
    }
  }
  return out;
}

export function resolveEventSubscriberIds(
  aotDispatch: AotPluginDispatch,
  event: string,
): string[] | null {
  const eventSubs = aotDispatch.eventSubscribers[event];
  const alwaysSubs = aotDispatch.alwaysActivePluginIds;
  if (eventSubs?.length && alwaysSubs?.length) return [...eventSubs, ...alwaysSubs];
  if (eventSubs?.length) return [...eventSubs];
  if (alwaysSubs?.length) return [...alwaysSubs];
  return null;
}

export async function runHostHandlers<T>(
  handlers: ReadonlyMap<string, (ctx: T) => Promise<void> | void>,
  ctx: T,
  kind: string,
): Promise<number> {
  for (const [id, handler] of handlers) {
    try {
      await handler(ctx);
    } catch (err) {
      console.error(`[plugin:${id}] ${kind} handler error:`, err);
    }
  }
  return handlers.size;
}

const appHosts = new WeakMap<Router<ServerEnv>, ServerPluginHost>();

export function getHostForApp(app: Router<ServerEnv>): ServerPluginHost | undefined {
  return appHosts.get(app);
}

export function attachHostToApp(app: Router<ServerEnv>, host: ServerPluginHost): void {
  appHosts.set(app, host);
}
