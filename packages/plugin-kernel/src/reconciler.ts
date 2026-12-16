import type { Kernel } from "./kernel.ts";
import type { PluginDefinition, ReconcilePluginEntry, ReconcileSnapshotEntry } from "./types.ts";

interface MountedState {
  readonly entry: ReconcilePluginEntry<unknown>;
  readonly configHash: string;
}

/**
 * Fast, deterministic FNV-1a 32-bit hash of JSON-serialized plugin config.
 */
function hashConfig(config: unknown): string {
  const json = config === undefined ? "{}" : (JSON.stringify(config) ?? "{}");
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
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
  }

  async reconcile(
    moduleStates: Readonly<Record<string, boolean>>,
    pluginConfigs: Readonly<Record<string, Record<string, unknown>>> = {},
    epoch?: number,
  ): Promise<boolean> {
    if (epoch !== undefined && this.lastEpoch === epoch) {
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

    for (const [id, entry] of this.registry) {
      const enabled = entry.locked ? true : (moduleStates[id] ?? entry.defaultEnabled ?? true);
      const config = pluginConfigs[id] ?? {};
      const configHash = hashConfig(config);
      const prev = this.mounted.get(id);

      if (!enabled) {
        if (prev) {
          await this.disposeEntry(id, prev.entry);
        }
        continue;
      }

      if (!prev) {
        toMount.push({ entry, config, configHash });
      } else if (prev.configHash !== configHash) {
        await this.disposeEntry(id, prev.entry);
        toMount.push({ entry, config, configHash });
      }
    }

    for (const item of toMount) {
      let def = this.cachedDefs.get(item.entry.id);
      if (!def) {
        def = await item.entry.load();
        this.cachedDefs.set(item.entry.id, def);
      }
      this.mounted.set(item.entry.id, {
        entry: item.entry,
        configHash: item.configHash,
      });
      await this.kernel.mount(item.entry.id, def, item.config);
    }

    await this.kernel.flush();

    if (epoch !== undefined) {
      this.lastEpoch = epoch;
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
