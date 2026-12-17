import type { Kernel } from "./kernel.ts";
import type { PluginDefinition, ReconcilePluginEntry, ReconcileSnapshotEntry } from "./types.ts";

interface MountedState {
  readonly entry: ReconcilePluginEntry<unknown>;
  readonly configHash: string;
  readonly configRef: unknown;
}

function hashJson(json: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

const EMPTY_CONFIG_HASH = hashJson("{}");
const EMPTY_CONFIG_OBJ: Record<string, unknown> = Object.freeze({});

function isEmptyPlainObject(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  for (const _ in value as Record<string, unknown>) {
    return false;
  }
  return true;
}

/**
 * Fast, deterministic FNV-1a 32-bit hash of JSON-serialized plugin config.
 */
function hashConfig(config: unknown): string {
  if (config === undefined || isEmptyPlainObject(config)) return EMPTY_CONFIG_HASH;
  return hashJson(JSON.stringify(config) ?? "{}");
}

/**
 * Epoch-keyed incremental plugin reconciler.
 * - Warm path when `epoch === lastEpoch`: single integer compare -> O(1) immediate return.
 * - Change path: disposes only disabled/reconfigured fibers and mounts newly enabled/reconfigured ones.
 */
export class PluginReconciler {
  private readonly kernel: Kernel;
  private readonly registry = new Map<string, ReconcilePluginEntry<unknown>>();
  private readonly mounted = new Map<string, MountedState>();
  private readonly cachedDefs = new Map<string, PluginDefinition<unknown>>();
  private lastEpoch: number | undefined;
  private syncedEpoch: number | undefined;
  private lastStatesSnapshot: Record<string, boolean> | null = null;
  private lastConfigsRef: Readonly<Record<string, Record<string, unknown>>> | null = null;
  private pendingReconcile: Promise<void> | null = null;

  constructor(kernel: Kernel) {
    this.kernel = kernel;
  }

  register<TConfig = Record<string, unknown>>(entry: ReconcilePluginEntry<TConfig>): void {
    this.registry.set(entry.id, entry as ReconcilePluginEntry<unknown>);
  }

  registerAll(entries: readonly ReconcilePluginEntry<never>[]): void {
    for (const entry of entries) {
      this.register(entry);
    }
  }

  has(id: string): boolean {
    return this.registry.has(id);
  }

  getRegisteredIds(): string[] {
    return [...this.registry.keys()];
  }

  invalidateEpoch(): void {
    this.lastEpoch = undefined;
    this.syncedEpoch = undefined;
    this.lastStatesSnapshot = null;
    this.lastConfigsRef = null;
  }

  isUpToDate(epoch?: number): boolean {
    return epoch !== undefined && this.lastEpoch === epoch;
  }

  isSubsetUpToDate(targetIds: readonly string[], epoch?: number): boolean {
    if (epoch === undefined) return false;
    if (this.lastEpoch === epoch) return true;
    if (this.syncedEpoch !== epoch || !this.lastStatesSnapshot) return false;
    for (let i = 0; i < targetIds.length; i++) {
      const id = targetIds[i]!;
      const entry = this.registry.get(id);
      if (!entry) continue;
      const enabled = entry.locked
        ? true
        : (this.lastStatesSnapshot[id] ?? entry.defaultEnabled ?? true);
      if (enabled && !this.mounted.has(id)) return false;
    }
    return true;
  }

  private matchesLastStates(
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>>,
  ): boolean {
    if (!this.lastStatesSnapshot) return false;
    if (this.lastConfigsRef !== pluginConfigs) {
      if (!isEmptyPlainObject(this.lastConfigsRef) || !isEmptyPlainObject(pluginConfigs)) {
        return false;
      }
    }
    for (const [id, entry] of this.registry) {
      const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
      if (this.lastStatesSnapshot[id] !== enabled) return false;
    }
    return true;
  }

  async reconcile(
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>> = EMPTY_CONFIG_OBJ as Record<
      string,
      Record<string, unknown>
    >,
    epoch?: number,
  ): Promise<boolean> {
    if (epoch !== undefined && this.lastEpoch === epoch) {
      if (this.kernel.hasPendingTransitions()) {
        await this.kernel.flush();
      }
      return false;
    }
    if (
      epoch === undefined &&
      !this.pendingReconcile &&
      this.matchesLastStates(moduleStates, pluginConfigs)
    ) {
      if (this.kernel.hasPendingTransitions()) {
        await this.kernel.flush();
      }
      return false;
    }

    if (this.pendingReconcile) {
      await this.pendingReconcile;
      if (epoch !== undefined && this.lastEpoch === epoch) {
        return false;
      }
    }

    const run = this.performReconcile(moduleStates, pluginConfigs, epoch);
    this.pendingReconcile = run;
    try {
      await run;
    } finally {
      this.pendingReconcile = null;
    }
    return true;
  }

  private async performReconcile(
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>>,
    epoch?: number,
  ): Promise<void> {
    const toMount: Array<{
      entry: ReconcilePluginEntry<unknown>;
      config: Record<string, unknown>;
      configHash: string;
    }> = [];
    const nextSnapshot: Record<string, boolean> = {};

    for (const [id, entry] of this.registry) {
      const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
      nextSnapshot[id] = enabled;
      const config = pluginConfigs[id] ?? (EMPTY_CONFIG_OBJ as Record<string, unknown>);
      const prev = this.mounted.get(id);

      if (!enabled) {
        if (prev) {
          await this.disposeEntry(id, prev.entry);
        }
        continue;
      }

      if (!prev) {
        toMount.push({ entry, config, configHash: hashConfig(config) });
      } else if (prev.configRef !== config) {
        const configHash = hashConfig(config);
        if (prev.configHash !== configHash) {
          await this.disposeEntry(id, prev.entry);
          toMount.push({ entry, config, configHash });
        } else {
          this.mounted.set(id, { entry: prev.entry, configHash, configRef: config });
        }
      }
    }

    const needLoad = toMount.filter((item) => !this.cachedDefs.has(item.entry.id));
    if (needLoad.length === 1) {
      const item = needLoad[0]!;
      this.cachedDefs.set(item.entry.id, await item.entry.load());
    } else if (needLoad.length > 1) {
      await Promise.all(
        needLoad.map(async (item) => {
          const def = await item.entry.load();
          this.cachedDefs.set(item.entry.id, def);
        }),
      );
    }

    for (let i = 0; i < toMount.length; i++) {
      const item = toMount[i]!;
      const def = this.cachedDefs.get(item.entry.id)!;
      this.mounted.set(item.entry.id, {
        entry: item.entry,
        configHash: item.configHash,
        configRef: item.config,
      });
      const pending = this.kernel.mountFast(item.entry.id, def, item.config);
      if (pending && typeof (pending as PromiseLike<unknown>).then === "function") {
        await pending;
      }
    }

    if (this.kernel.hasPendingTransitions()) {
      await this.kernel.flush();
    }

    this.lastStatesSnapshot = nextSnapshot;
    this.lastConfigsRef = pluginConfigs;
    if (epoch !== undefined) {
      this.lastEpoch = epoch;
      this.syncedEpoch = epoch;
    }
  }

  async reconcileSubset(
    targetIds: readonly string[],
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>> = EMPTY_CONFIG_OBJ as Record<
      string,
      Record<string, unknown>
    >,
    epoch?: number,
  ): Promise<boolean> {
    if (this.pendingReconcile) {
      await this.pendingReconcile;
    }
    if (this.isSubsetUpToDate(targetIds, epoch)) {
      if (this.kernel.hasPendingTransitions()) {
        await this.kernel.flush();
      }
      return false;
    }

    const run = this.performSubsetReconcile(targetIds, moduleStates, pluginConfigs, epoch);
    this.pendingReconcile = run;
    try {
      await run;
    } finally {
      this.pendingReconcile = null;
    }
    return true;
  }

  private async performSubsetReconcile(
    targetIds: readonly string[],
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>>,
    epoch?: number,
  ): Promise<void> {
    const epochChanged =
      epoch === undefined || (epoch !== this.syncedEpoch && epoch !== this.lastEpoch);
    if (epochChanged) {
      const nextSnapshot: Record<string, boolean> = {};
      for (const [id, entry] of this.registry) {
        const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
        nextSnapshot[id] = enabled;
        const prev = this.mounted.get(id);
        if (!prev) continue;
        if (!enabled) {
          await this.disposeEntry(id, prev.entry);
          continue;
        }
        const config = pluginConfigs[id] ?? (EMPTY_CONFIG_OBJ as Record<string, unknown>);
        if (prev.configRef !== config) {
          const configHash = hashConfig(config);
          if (prev.configHash !== configHash) {
            await this.disposeEntry(id, prev.entry);
          } else {
            this.mounted.set(id, { entry: prev.entry, configHash, configRef: config });
          }
        }
      }
      this.lastStatesSnapshot = nextSnapshot;
      this.lastConfigsRef = pluginConfigs;
      if (epoch !== undefined) {
        this.syncedEpoch = epoch;
        if (this.lastEpoch !== epoch) {
          this.lastEpoch = undefined;
        }
      }
    }

    const toMount: Array<{
      entry: ReconcilePluginEntry<unknown>;
      config: Record<string, unknown>;
      configHash: string;
    }> = [];
    const seen = new Set<string>();
    for (let i = 0; i < targetIds.length; i++) {
      const id = targetIds[i]!;
      if (seen.has(id)) continue;
      seen.add(id);
      const entry = this.registry.get(id);
      if (!entry) continue;
      const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
      if (!enabled || this.mounted.has(id)) continue;
      const config = pluginConfigs[id] ?? (EMPTY_CONFIG_OBJ as Record<string, unknown>);
      toMount.push({ entry, config, configHash: hashConfig(config) });
    }

    if (toMount.length === 1) {
      const item = toMount[0]!;
      if (!this.cachedDefs.has(item.entry.id)) {
        this.cachedDefs.set(item.entry.id, await item.entry.load());
      }
      const def = this.cachedDefs.get(item.entry.id)!;
      this.mounted.set(item.entry.id, {
        entry: item.entry,
        configHash: item.configHash,
        configRef: item.config,
      });
      const pending = this.kernel.mountFast(item.entry.id, def, item.config);
      if (pending && typeof (pending as PromiseLike<unknown>).then === "function") {
        await pending;
      }
    } else if (toMount.length > 1) {
      const needLoad = toMount.filter((item) => !this.cachedDefs.has(item.entry.id));
      if (needLoad.length === 1) {
        const item = needLoad[0]!;
        this.cachedDefs.set(item.entry.id, await item.entry.load());
      } else if (needLoad.length > 1) {
        await Promise.all(
          needLoad.map(async (item) => {
            const def = await item.entry.load();
            this.cachedDefs.set(item.entry.id, def);
          }),
        );
      }
      for (let i = 0; i < toMount.length; i++) {
        const item = toMount[i]!;
        const def = this.cachedDefs.get(item.entry.id)!;
        this.mounted.set(item.entry.id, {
          entry: item.entry,
          configHash: item.configHash,
          configRef: item.config,
        });
        const pending = this.kernel.mountFast(item.entry.id, def, item.config);
        if (pending && typeof (pending as PromiseLike<unknown>).then === "function") {
          await pending;
        }
      }
    }

    if (this.kernel.hasPendingTransitions()) {
      await this.kernel.flush();
    }
  }

  private async disposeEntry(id: string, entry: ReconcilePluginEntry<unknown>): Promise<void> {
    const fiber = this.kernel.getFiber(id);
    if (fiber) {
      if (entry.onDeactivate) {
        try {
          const ctx = (
            fiber as unknown as { getContext?: () => import("./types.ts").PluginRuntimeContext }
          ).getContext?.();
          if (ctx) {
            await entry.onDeactivate(ctx);
          }
        } catch (err) {
          this.kernel.reportError(id, "onDeactivate", err);
        }
      }
      await fiber.dispose();
    }
    this.mounted.delete(id);
  }

  snapshot(moduleStates: Readonly<Record<string, boolean>>): ReconcileSnapshotEntry[] {
    const out: ReconcileSnapshotEntry[] = [];
    for (const [id, entry] of this.registry) {
      const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
      const fiber = this.kernel.getFiber(id);
      out.push({
        id,
        enabled,
        state: !enabled ? "disabled" : (fiber?.state ?? "pending"),
        ...(fiber?.error ? { error: fiber.error.message } : {}),
        providedServices: fiber?.providedServices ?? [],
        requiredServices: fiber?.requiredServices ?? [],
        optionalServices: fiber?.optionalServices ?? [],
      });
    }
    return out;
  }
}
