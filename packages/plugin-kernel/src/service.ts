import type { Disposer, PluginRuntimeContext, ServiceKey, ServiceValue } from "./types.ts";

export interface ServiceRecord {
  readonly name: string;
  readonly impl: unknown;
  readonly ownerId: string;
}

export type ServiceChangeListener = (name: string, available: boolean) => void;

/**
 * Null-prototype service registry.
 * O(1) direct property lookup with zero Proxy overhead.
 */
export class ServiceRegistry {
  private readonly records: Record<string, ServiceRecord> = Object.create(null);
  private readonly listeners = new Set<ServiceChangeListener>();
  private readonly listenersByName = new Map<string, Set<ServiceChangeListener>>();

  get<K extends ServiceKey>(name: K): ServiceValue<K> | undefined {
    const rec = this.records[name];
    return rec ? (rec.impl as ServiceValue<K>) : undefined;
  }

  has(name: string): boolean {
    return this.records[name] !== undefined;
  }

  list(): string[] {
    return Object.keys(this.records);
  }

  onChange(listener: ServiceChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onServiceChange(name: string, listener: ServiceChangeListener): () => void {
    let set = this.listenersByName.get(name);
    if (!set) {
      set = new Set();
      this.listenersByName.set(name, set);
    }
    set.add(listener);
    return () => {
      const current = this.listenersByName.get(name);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listenersByName.delete(name);
      }
    };
  }

  provide<K extends ServiceKey>(name: K, impl: ServiceValue<K>, ownerId: string): Disposer {
    const prev = this.records[name];
    if (prev !== undefined) {
      delete this.records[name];
      this.notify(name, false);
    }
    const nextRecord: ServiceRecord = { name, impl, ownerId };
    this.records[name] = nextRecord;
    this.notify(name, true);
    return () => {
      if (this.records[name] === nextRecord) {
        delete this.records[name];
        this.notify(name, false);
      }
    };
  }

  private notify(name: string, available: boolean): void {
    const keyed = this.listenersByName.get(name);
    if (keyed) {
      for (const listener of keyed) {
        listener(name, available);
      }
    }
    if (this.listeners.size > 0) {
      for (const listener of this.listeners) {
        listener(name, available);
      }
    }
  }
}

/**
 * Optional Cordis-style base class for stateful services.
 */
export abstract class Service<TConfig = Record<string, unknown>> {
  static readonly inject?:
    | readonly string[]
    | { required?: readonly string[]; optional?: readonly string[] };
  protected readonly ctx: PluginRuntimeContext;
  protected readonly config: TConfig;

  constructor(ctx: PluginRuntimeContext, config: TConfig) {
    this.ctx = ctx;
    this.config = config;
  }

  start?(): void | Promise<void>;
  stop?(): void | Promise<void>;
}
