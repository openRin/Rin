import type { FeatureManifest } from "@openrin/contracts";
import { bumpCacheEpoch } from "@openrin/core";
import type { BundledMigration } from "@openrin/db/migrations";
import { ResourceRuntimeService } from "@openrin/edge-core/resources";
import { createKernel, type Kernel, PluginReconciler } from "@openrin/plugin-kernel";
import type {
  CronContext,
  EmailHandlerContext,
  QueueTaskContext,
} from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "./env.ts";
import {
  type CachedReconcileSnapshot,
  getIsolateCache,
  invalidateIsolateCache,
} from "./isolate-cache.ts";
import {
  type AotPluginDispatch,
  collectPluginMigrations,
  getOrLoadServerPluginSnapshot,
  invalidateServerPluginSnapshot,
  primePluginSnapshotSlot,
  type RegisteredServerPluginEntry,
  resolveEventSubscriberIds,
  runHostHandlers,
} from "./plugin-host-snapshot.ts";
import { createHostServices, type HostServiceState } from "./plugin-services.ts";
import type { Router } from "./router.ts";

export {
  type AotPluginDispatch,
  invalidateServerPluginSnapshot,
  type RegisteredServerPluginEntry,
} from "./plugin-host-snapshot.ts";

export class ServerPluginHost {
  readonly kernel: Kernel;
  readonly reconciler: PluginReconciler;
  readonly entries = new Map<string, RegisteredServerPluginEntry>();
  readonly state: HostServiceState;
  readonly resources = new ResourceRuntimeService();
  readonly aotDispatch?: AotPluginDispatch;
  private readonly activatedEvents = new Set<string>();
  private activatedEventsEpoch: number | undefined;
  private lastReconciledDb: D1Database | null = null;
  private dbEpochGeneration = 0;

  private resolveEffectiveEpoch(cacheKey: D1Database, snapEpoch: number): number {
    if (this.lastReconciledDb !== cacheKey) {
      this.lastReconciledDb = cacheKey;
      this.dbEpochGeneration += 1;
      this.activatedEvents.clear();
      this.activatedEventsEpoch = undefined;
    }
    return this.dbEpochGeneration * 1_000_000 + snapEpoch;
  }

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
      emailHandlers: new Map(),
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
    for (const [key, service] of Object.entries(services)) {
      this.kernel.provide(key as never, service as never);
    }
    this.kernel.provide("resources", this.resources);
  }

  getAllManifests(): FeatureManifest[] {
    return [...this.entries.values()].map((e) => e.manifest);
  }

  getAllMigrations(): BundledMigration[] {
    return collectPluginMigrations(this.entries.values());
  }

  reconcile(env: RinEnv, db: D1Database = env.DB): Promise<void> | void {
    this.state.db = db;
    this.state.env = env;
    const cacheKey = env.DB ?? db;
    const slot = getIsolateCache(cacheKey).pluginSnapshot;
    const snap = slot?.value;
    if (
      snap &&
      snap.expiresAt > Date.now() &&
      slot.forcedEnv === env.RIN_FORCE_PLUGINS &&
      this.reconciler.isUpToDate(this.resolveEffectiveEpoch(cacheKey, snap.epoch))
    ) {
      this.state.pluginConfigs = snap.configs;
      return;
    }
    return this.reconcileAsync(env, db, cacheKey);
  }

  isPublicReadPath(path: string): boolean {
    return this.aotDispatch?.isPublicReadPath?.(path) ?? false;
  }

  reconcileForPath(path: string, env: RinEnv, db: D1Database = env.DB): Promise<void> | void {
    return this.aotDispatch
      ? this.reconcileForPluginIds(this.aotDispatch.resolveRoutePluginIds(path), env, db)
      : this.reconcile(env, db);
  }

  reconcileForCron(env: RinEnv, db: D1Database = env.DB): Promise<void> | void {
    return this.aotDispatch
      ? this.reconcileForPluginIds(this.aotDispatch.cronPluginIds, env, db)
      : this.reconcile(env, db);
  }

  reconcileForQueue(env: RinEnv, db: D1Database = env.DB): Promise<void> | void {
    return this.aotDispatch
      ? this.reconcileForPluginIds(this.aotDispatch.queuePluginIds, env, db)
      : this.reconcile(env, db);
  }

  reconcileForEmail(env: RinEnv, db: D1Database = env.DB): Promise<void> | void {
    return this.aotDispatch?.emailPluginIds
      ? this.reconcileForPluginIds(this.aotDispatch.emailPluginIds, env, db)
      : this.reconcile(env, db);
  }

  private reconcileForPluginIds(
    targetIds: readonly string[],
    env: RinEnv,
    db: D1Database,
  ): Promise<void> | void {
    this.state.db = db;
    this.state.env = env;
    if (targetIds.length === 0) return;
    const cacheKey = env.DB ?? db;
    const slot = getIsolateCache(cacheKey).pluginSnapshot;
    const snap = slot?.value;
    if (
      snap &&
      snap.expiresAt > Date.now() &&
      slot.forcedEnv === env.RIN_FORCE_PLUGINS &&
      this.reconciler.isSubsetUpToDate(targetIds, this.resolveEffectiveEpoch(cacheKey, snap.epoch))
    ) {
      this.state.pluginConfigs = snap.configs;
      return;
    }
    return this.reconcileSubsetAsync(targetIds, env, db, cacheKey);
  }

  private ensureEventSubscribers(event: string): Promise<void> | void {
    if (!this.aotDispatch) return undefined;
    const cacheKey = this.state.env?.DB ?? this.state.db;
    const snap = getIsolateCache(cacheKey).pluginSnapshot?.value;
    const snapFresh = Boolean(snap && snap.expiresAt > Date.now());
    const effectiveEpoch = snapFresh
      ? this.resolveEffectiveEpoch(cacheKey, snap!.epoch)
      : undefined;
    if (!snapFresh || this.activatedEventsEpoch !== effectiveEpoch) {
      this.activatedEvents.clear();
      this.activatedEventsEpoch = effectiveEpoch;
    }
    if (snapFresh && this.activatedEvents.has(event)) return undefined;

    const subs = resolveEventSubscriberIds(this.aotDispatch, event);
    if (!subs) {
      this.activatedEvents.add(event);
      return undefined;
    }
    if (
      snap &&
      snap.expiresAt > Date.now() &&
      this.reconciler.isSubsetUpToDate(subs, this.resolveEffectiveEpoch(cacheKey, snap.epoch))
    ) {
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

  getSnapshot(
    env: RinEnv,
    db: D1Database = env.DB,
    cacheKey: D1Database = env.DB ?? db,
  ): Promise<CachedReconcileSnapshot> {
    return getOrLoadServerPluginSnapshot(env, db, cacheKey, this.getAllManifests());
  }

  async isPluginEnabled(id: string, env: RinEnv, db: D1Database = env.DB): Promise<boolean> {
    const snap = await this.getSnapshot(env, db);
    return snap.states[id] ?? this.entries.get(id)?.defaultEnabled ?? false;
  }

  private async reconcileSubsetAsync(
    targetIds: readonly string[],
    env: RinEnv,
    db: D1Database,
    cacheKey: D1Database,
  ): Promise<void> {
    const snap = await this.getSnapshot(env, db, cacheKey);
    this.state.pluginConfigs = snap.configs;
    await this.reconciler.reconcileSubset(
      targetIds,
      snap.states,
      snap.configs,
      this.resolveEffectiveEpoch(cacheKey, snap.epoch),
    );
  }

  private async reconcileAsync(env: RinEnv, db: D1Database, cacheKey: D1Database): Promise<void> {
    const snap = await this.getSnapshot(env, db, cacheKey);
    this.state.pluginConfigs = snap.configs;
    await this.reconciler.reconcile(
      snap.states,
      snap.configs,
      this.resolveEffectiveEpoch(cacheKey, snap.epoch),
    );
  }

  primeSnapshotFromSettingsMap(
    env: RinEnv,
    db: D1Database,
    byKey: ReadonlyMap<string, string>,
  ): void {
    this.state.db = db;
    this.state.env = env;
    const configs = primePluginSnapshotSlot(
      env.DB ?? db,
      env.RIN_FORCE_PLUGINS,
      this.getAllManifests(),
      byKey,
    );
    if (configs) {
      this.state.pluginConfigs = configs;
    }
  }

  async runCronAll(ctx: CronContext): Promise<void> {
    await runHostHandlers(this.state.cronHandlers, ctx, "cron");
  }

  async runEmailAll(ctx: EmailHandlerContext): Promise<number> {
    return runHostHandlers(this.state.emailHandlers, ctx, "email");
  }

  async dispatchQueueTask(
    taskType: string,
    data: Record<string, unknown>,
    ctx: QueueTaskContext,
  ): Promise<boolean> {
    const handler = this.state.queueHandlers.get(taskType);
    if (!handler) return false;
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
