import type { FeatureManifest } from "@openrin/contracts";
import {
  bumpCacheEpoch,
  parseLockedModuleIds,
  resolveModuleStates,
  SETTING_KEYS,
} from "@openrin/core";
import type { BundledMigration } from "@openrin/db/migrations";
import { ResourceRuntimeService } from "@openrin/edge-core/resources";
import {
  createKernel,
  type Kernel,
  PluginReconciler,
  type ReconcilePluginEntry,
} from "@openrin/plugin-kernel";
import type { PluginConfigSchema } from "@openrin/plugin-kernel/schema";
import type {
  CronContext,
  PluginMigration,
  QueueTaskContext,
  ServerPluginDefinition,
} from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "./env.ts";
import {
  type CachedReconcileSnapshot,
  getIsolateCache,
  invalidateIsolateCache,
} from "./isolate-cache.ts";
import { createHostServices, type HostServiceState } from "./plugin-services.ts";
import type { Router } from "./router.ts";

export interface AotPluginDispatch {
  readonly resolveRoutePluginIds: (path: string) => readonly string[];
  readonly eventSubscribers: Readonly<Record<string, readonly string[]>>;
  readonly cronPluginIds: readonly string[];
  readonly queuePluginIds: readonly string[];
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
    const bucket = getIsolateCache(d1);
    delete bucket.snapshot;
    delete bucket.snapshotInFlight;
    delete bucket.featureStates;
    bucket.snapshotGen = (bucket.snapshotGen ?? 0) + 1;
    return;
  }
  invalidateIsolateCache();
}

export class ServerPluginHost {
  readonly kernel: Kernel;
  readonly reconciler: PluginReconciler;
  readonly entries = new Map<string, RegisteredServerPluginEntry>();
  readonly state: HostServiceState;
  readonly resources = new ResourceRuntimeService();
  readonly aotDispatch?: AotPluginDispatch;
  private readonly activatedEvents = new Set<string>();
  private activatedEventsEpoch: number | undefined;

  constructor(
    app: Router<ServerEnv>,
    initialDb: D1Database,
    plugins: readonly RegisteredServerPluginEntry[],
    lockedIds: readonly string[] = [],
    aotDispatch?: AotPluginDispatch,
  ) {
    this.aotDispatch = aotDispatch;
    this.kernel = createKernel();
    this.reconciler = new PluginReconciler(this.kernel);
    if (aotDispatch) {
      this.kernel.events.setBeforeDispatch((event) => this.ensureEventSubscribers(event));
    }
    const lockedSet = new Set(lockedIds);

    for (const p of plugins) {
      const entry: RegisteredServerPluginEntry = lockedSet.has(p.id)
        ? { ...p, locked: true, manifest: { ...p.manifest, locked: true } }
        : p;
      this.entries.set(entry.id, entry);
      this.reconciler.register(entry);
    }

    this.state = {
      db: initialDb,
      pluginConfigs: {},
      cronHandlers: new Map(),
      queueHandlers: new Map(),
      preParsers: [],
      postRenderers: [],
      bumpCacheEpoch: async () => {
        const next = await bumpCacheEpoch(this.state.db);
        invalidateServerPluginSnapshot(this.state.env?.DB ?? this.state.db);
        return next;
      },
      invalidateIsolate: () => {
        invalidateIsolateCache(this.state.env?.DB ?? this.state.db);
        this.reconciler.invalidateEpoch();
        this.activatedEvents.clear();
        this.activatedEventsEpoch = undefined;
      },
    };

    const services = createHostServices(app, this.state);
    this.kernel.provide("db", services.db);
    this.kernel.provide("settings", services.settings);
    this.kernel.provide("router", services.router);
    this.kernel.provide("cron", services.cron);
    this.kernel.provide("queue", services.queue);
    this.kernel.provide("markdown", services.markdown);
    this.kernel.provide("cache", services.cache);
    this.kernel.provide("auth", services.auth);
    this.kernel.provide("ai", services.ai);
    this.kernel.provide("storage", services.storage);
    this.kernel.provide("notifier", services.notifier);
    this.kernel.provide("resources", this.resources);
  }

  getAllManifests(): FeatureManifest[] {
    return [...this.entries.values()].map((e) => e.manifest);
  }

  getAllMigrations(): BundledMigration[] {
    const out: BundledMigration[] = [];
    for (const entry of this.entries.values()) {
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

  reconcile(env: RinEnv, db: D1Database = env.DB): Promise<void> | void {
    this.state.db = db;
    this.state.env = env;
    const cacheKey = env.DB ?? db;

    const now = Date.now();
    const snap = getIsolateCache(cacheKey).snapshot;
    if (snap && snap.expiresAt > now && this.reconciler.isUpToDate(snap.epoch)) {
      this.state.pluginConfigs = snap.configs;
      return;
    }

    return this.reconcileAsync(db, env.RIN_FORCE_PLUGINS, cacheKey, snap, now);
  }

  isPublicReadPath(path: string): boolean {
    return this.aotDispatch?.isPublicReadPath?.(path) ?? false;
  }

  reconcileForPath(path: string, env: RinEnv, db: D1Database = env.DB): Promise<void> | void {
    if (!this.aotDispatch) {
      return this.reconcile(env, db);
    }
    const targetIds = this.aotDispatch.resolveRoutePluginIds(path);
    return this.reconcileForPluginIds(targetIds, env, db);
  }

  reconcileForCron(env: RinEnv, db: D1Database = env.DB): Promise<void> | void {
    if (!this.aotDispatch) {
      return this.reconcile(env, db);
    }
    return this.reconcileForPluginIds(this.aotDispatch.cronPluginIds, env, db);
  }

  reconcileForQueue(env: RinEnv, db: D1Database = env.DB): Promise<void> | void {
    if (!this.aotDispatch) {
      return this.reconcile(env, db);
    }
    return this.reconcileForPluginIds(this.aotDispatch.queuePluginIds, env, db);
  }

  private reconcileForPluginIds(
    targetIds: readonly string[],
    env: RinEnv,
    db: D1Database,
  ): Promise<void> | void {
    this.state.db = db;
    this.state.env = env;
    const cacheKey = env.DB ?? db;
    const now = Date.now();
    const snap = getIsolateCache(cacheKey).snapshot;
    if (snap && snap.expiresAt > now && this.reconciler.isSubsetUpToDate(targetIds, snap.epoch)) {
      this.state.pluginConfigs = snap.configs;
      return;
    }
    return this.reconcileSubsetAsync(targetIds, db, env.RIN_FORCE_PLUGINS, cacheKey, snap, now);
  }

  private ensureEventSubscribers(event: string): Promise<void> | void {
    if (!this.aotDispatch) return undefined;
    const cacheKey = this.state.env?.DB ?? this.state.db;
    const snap = getIsolateCache(cacheKey).snapshot;
    if (snap && this.activatedEventsEpoch !== snap.epoch) {
      this.activatedEvents.clear();
      this.activatedEventsEpoch = snap.epoch;
    }
    if (this.activatedEvents.has(event)) return undefined;

    const eventSubs = this.aotDispatch.eventSubscribers[event];
    const alwaysSubs = this.aotDispatch.alwaysActivePluginIds;
    const hasEventSubs = Boolean(eventSubs && eventSubs.length > 0);
    const hasAlwaysSubs = Boolean(alwaysSubs && alwaysSubs.length > 0);
    if (!hasEventSubs && !hasAlwaysSubs) {
      this.activatedEvents.add(event);
      return undefined;
    }
    const subs =
      hasEventSubs && hasAlwaysSubs
        ? [...eventSubs!, ...alwaysSubs!]
        : hasEventSubs
          ? eventSubs!
          : alwaysSubs!;
    if (snap && snap.expiresAt > Date.now() && this.reconciler.isSubsetUpToDate(subs, snap.epoch)) {
      this.activatedEvents.add(event);
      return undefined;
    }
    const env = this.state.env ?? ({ DB: this.state.db } as RinEnv);
    const pending = this.reconcileForPluginIds(subs, env, this.state.db);
    if (pending && typeof (pending as PromiseLike<void>).then === "function") {
      return pending.then(() => {
        this.activatedEvents.add(event);
      });
    }
    this.activatedEvents.add(event);
    return undefined;
  }

  private async getOrLoadSnapshot(
    db: D1Database,
    forcedRawEnv: string | undefined,
    cacheKey: D1Database,
    existingSnap: CachedReconcileSnapshot | undefined,
    now: number,
  ): Promise<CachedReconcileSnapshot> {
    if (existingSnap && existingSnap.expiresAt > now) {
      return existingSnap;
    }
    const bucket = getIsolateCache(cacheKey);
    if (bucket.snapshot && bucket.snapshot.expiresAt > now) {
      return bucket.snapshot;
    }
    if (!bucket.snapshotInFlight) {
      const gen = bucket.snapshotGen ?? 0;
      bucket.snapshotInFlight = this.readSnapshotFromDb(db, forcedRawEnv)
        .then((snap) => {
          if ((bucket.snapshotGen ?? 0) === gen) {
            bucket.snapshot = snap;
          }
          return snap;
        })
        .finally(() => {
          delete bucket.snapshotInFlight;
        });
    }
    return bucket.snapshotInFlight;
  }

  private async reconcileSubsetAsync(
    targetIds: readonly string[],
    db: D1Database,
    forcedRawEnv: string | undefined,
    cacheKey: D1Database,
    existingSnap: CachedReconcileSnapshot | undefined,
    now: number,
  ): Promise<void> {
    const snap = await this.getOrLoadSnapshot(db, forcedRawEnv, cacheKey, existingSnap, now);
    this.state.pluginConfigs = snap.configs;
    await this.reconciler.reconcileSubset(targetIds, snap.states, snap.configs, snap.epoch);
  }

  private async reconcileAsync(
    db: D1Database,
    forcedRawEnv: string | undefined,
    cacheKey: D1Database,
    existingSnap: CachedReconcileSnapshot | undefined,
    now: number,
  ): Promise<void> {
    const snap = await this.getOrLoadSnapshot(db, forcedRawEnv, cacheKey, existingSnap, now);
    this.state.pluginConfigs = snap.configs;
    await this.reconciler.reconcile(snap.states, snap.configs, snap.epoch);
  }

  private async readSnapshotFromDb(
    db: D1Database,
    forcedRawEnv?: string,
  ): Promise<CachedReconcileSnapshot> {
    const manifests = this.getAllManifests();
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

    const states = resolveModuleStates(overrides, manifests, lockedSet);
    return { states, configs, epoch, expiresAt: Date.now() + SNAPSHOT_TTL_MS };
  }

  async runCronAll(ctx: CronContext): Promise<void> {
    for (const [id, handler] of this.state.cronHandlers) {
      try {
        await handler(ctx);
      } catch (err) {
        console.error(`[plugin:${id}] cron handler error:`, err);
      }
    }
  }

  async dispatchQueueTask(
    taskType: string,
    data: Record<string, unknown>,
    ctx: QueueTaskContext,
  ): Promise<boolean> {
    const handler = this.state.queueHandlers.get(taskType);
    if (!handler) {
      return false;
    }
    await handler(data, ctx);
    return true;
  }
}

const appHosts = new WeakMap<Router<ServerEnv>, ServerPluginHost>();

export function getHostForApp(app: Router<ServerEnv>): ServerPluginHost | undefined {
  return appHosts.get(app);
}

export function attachHostToApp(app: Router<ServerEnv>, host: ServerPluginHost): void {
  appHosts.set(app, host);
}
