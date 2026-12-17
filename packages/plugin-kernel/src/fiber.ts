import type { ServiceRegistry } from "./service.ts";
import {
  type Disposer,
  type FiberState,
  normalizeInject,
  type PluginDefinition,
  type PluginFiberHandle,
  type PluginRuntimeContext,
} from "./types.ts";

export interface FiberHost {
  readonly services: ServiceRegistry;
  createContext(fiber: Fiber): PluginRuntimeContext;
  onFiberDisposed(fiber: Fiber): void;
  reportError(pluginId: string, phase: string, err: unknown): void;
  trackTransition(promise: Promise<void>): void;
}

/**
 * Deterministic lifecycle unit for a mounted plugin.
 * Tracks all registered side effects and unwinds them in strict LIFO order.
 */
export class Fiber implements PluginFiberHandle {
  readonly id: string;
  readonly def: PluginDefinition<unknown>;
  readonly config: unknown;
  readonly requiredServices: readonly string[];
  readonly optionalServices: readonly string[];
  readonly providedServices: string[] = [];
  readonly children = new Set<Fiber>();
  readonly parent: Fiber | null;

  state: FiberState = "pending";
  error?: Error;

  private readonly host: FiberHost;
  private readonly disposers: Disposer[] = [];
  private readonly ctx: PluginRuntimeContext;
  private unsubServices?: () => void;
  private activePromise: Promise<void> | null = null;
  private unwindPromise: Promise<void> | null = null;
  private disposed = false;

  constructor(
    id: string,
    def: PluginDefinition<unknown>,
    config: unknown,
    host: FiberHost,
    parent: Fiber | null = null,
  ) {
    this.id = id;
    this.def = def;
    this.config = config;
    this.host = host;
    this.parent = parent;
    const normalized = normalizeInject(def.inject);
    this.requiredServices = normalized.required;
    this.optionalServices = normalized.optional;
    this.ctx = host.createContext(this);
    if (parent) {
      parent.children.add(this);
    }
  }

  addDisposer(disposer: Disposer): Disposer {
    if (this.disposed || this.state === "disposing" || this.state === "disposed") {
      // Immediately dispose if fiber is already tearing down.
      Promise.resolve(disposer()).catch((err) =>
        this.host.reportError(this.id, "late-dispose", err),
      );
      return () => {};
    }
    this.disposers.push(disposer);
    return () => {
      const idx = this.disposers.indexOf(disposer);
      if (idx === -1) return;
      this.disposers.splice(idx, 1);
      return disposer();
    };
  }

  recordProvidedService(name: string): void {
    if (!this.providedServices.includes(name)) {
      this.providedServices.push(name);
    }
  }

  getContext(): PluginRuntimeContext {
    return this.ctx;
  }

  private allRequiredAvailable(): boolean {
    for (let i = 0; i < this.requiredServices.length; i++) {
      if (!this.host.services.has(this.requiredServices[i]!)) {
        return false;
      }
    }
    return true;
  }

  start(): Promise<void> {
    const res = this.startFast();
    return res ?? Promise.resolve();
  }

  startFast(): Promise<void> | undefined {
    if (this.disposed) return undefined;

    if (this.requiredServices.length > 0 && !this.unsubServices) {
      const handler = (_name: string, available: boolean) => {
        if (this.disposed) return;
        if (!available && this.state === "active") {
          this.host.trackTransition(this.unwindToPending());
        } else if (available && this.state === "pending" && this.allRequiredAvailable()) {
          this.host.trackTransition(this.activate());
        }
      };
      if (this.requiredServices.length === 1) {
        this.unsubServices = this.host.services.onServiceChange(this.requiredServices[0]!, handler);
      } else {
        const unsubs = this.requiredServices.map((svc) =>
          this.host.services.onServiceChange(svc, handler),
        );
        this.unsubServices = () => {
          for (let i = 0; i < unsubs.length; i++) unsubs[i]!();
        };
      }
    }

    if (this.allRequiredAvailable()) {
      return this.activateFast();
    }
    this.state = "pending";
    return undefined;
  }

  private activate(): Promise<void> {
    return this.activateFast() ?? Promise.resolve();
  }

  private activateFast(): Promise<void> | undefined {
    if (this.disposed || this.state === "active") return undefined;
    if (this.activePromise) {
      return this.activePromise;
    }

    this.error = undefined;
    try {
      const result = this.def.apply(this.ctx, this.config);
      if (result && typeof (result as PromiseLike<void>).then === "function") {
        const run = (async () => {
          try {
            await result;
            if (!this.disposed) {
              if (!this.allRequiredAvailable()) {
                await this.unwindChildren();
                await this.unwindDisposers();
                if (!this.disposed) {
                  this.state = "pending";
                }
              } else {
                this.state = "active";
              }
            }
          } catch (err) {
            this.error = err instanceof Error ? err : new Error(String(err));
            this.state = "failed";
            this.host.reportError(this.id, "apply", err);
            await this.unwindDisposers();
          } finally {
            this.activePromise = null;
          }
        })();
        this.activePromise = run;
        return run;
      }
      if (!this.disposed) {
        this.state = "active";
      }
      return undefined;
    } catch (err) {
      this.error = err instanceof Error ? err : new Error(String(err));
      this.state = "failed";
      this.host.reportError(this.id, "apply", err);
      return this.unwindDisposers();
    }
  }

  private async unwindToPending(): Promise<void> {
    if (this.disposed || this.state === "disposing" || this.unwindPromise) return;
    const run = (async () => {
      this.state = "disposing";
      await this.unwindChildren();
      await this.unwindDisposers();
      if (!this.disposed) {
        this.state = "pending";
        if (this.allRequiredAvailable()) {
          await this.activate();
        }
      }
    })();
    this.unwindPromise = run;
    try {
      await run;
    } finally {
      if (this.unwindPromise === run) {
        this.unwindPromise = null;
      }
    }
  }

  private async unwindChildren(): Promise<void> {
    const childList = [...this.children].reverse();
    for (const child of childList) {
      await child.dispose();
    }
    this.children.clear();
  }

  private async unwindDisposers(): Promise<void> {
    while (this.disposers.length > 0) {
      const fn = this.disposers.pop()!;
      try {
        await fn();
      } catch (err) {
        this.host.reportError(this.id, "dispose", err);
      }
    }
    this.providedServices.length = 0;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.state = "disposing";
    this.unsubServices?.();
    this.unsubServices = undefined;

    if (this.activePromise) {
      await this.activePromise.catch(() => {});
    }
    if (this.unwindPromise) {
      await this.unwindPromise.catch(() => {});
    }

    await this.unwindChildren();
    await this.unwindDisposers();
    this.state = "disposed";
    this.parent?.children.delete(this);
    this.host.onFiberDisposed(this);
  }
}
