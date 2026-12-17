import { createFiberContext, type KernelContextBackend } from "./context.ts";
import { EventBus } from "./events.ts";
import { Fiber, type FiberHost } from "./fiber.ts";
import { ServiceRegistry } from "./service.ts";
import type {
  Disposer,
  EventEmitter,
  PluginDefinition,
  PluginFiberHandle,
  PluginLogger,
  PluginRuntimeContext,
  ServiceKey,
  ServiceValue,
} from "./types.ts";

export interface CreateKernelOptions {
  readonly onError?: (pluginId: string, phase: string, err: unknown) => void;
  readonly createLogger?: (pluginId: string) => PluginLogger;
}

export class Kernel implements FiberHost, KernelContextBackend {
  readonly services = new ServiceRegistry();
  readonly events = new EventBus();
  private readonly fibers = new Map<string, Fiber>();
  private readonly transitions = new Set<Promise<void>>();
  private readonly onErrorHandler?: (pluginId: string, phase: string, err: unknown) => void;
  private readonly loggerFactory?: (pluginId: string) => PluginLogger;
  private anonSeq = 1;

  constructor(options: CreateKernelOptions = {}) {
    this.onErrorHandler = options.onError;
    this.loggerFactory = options.createLogger;
  }

  get emit(): EventEmitter {
    return this.events;
  }

  createLogger(pluginId: string): PluginLogger {
    if (this.loggerFactory) {
      return this.loggerFactory(pluginId);
    }
    return {
      debug: (msg, data) => {
        if (data !== undefined) console.debug(`[plugin:${pluginId}] ${msg}`, data);
      },
      info: (msg, data) => {
        if (data !== undefined) console.info(`[plugin:${pluginId}] ${msg}`, data);
        else console.info(`[plugin:${pluginId}] ${msg}`);
      },
      warn: (msg, data) => {
        if (data !== undefined) console.warn(`[plugin:${pluginId}] ${msg}`, data);
        else console.warn(`[plugin:${pluginId}] ${msg}`);
      },
      error: (msg, data) => {
        if (data !== undefined) console.error(`[plugin:${pluginId}] ${msg}`, data);
        else console.error(`[plugin:${pluginId}] ${msg}`);
      },
    };
  }

  trackTransition(promise: Promise<void>): void {
    const tracked = promise.finally(() => {
      this.transitions.delete(tracked);
    });
    this.transitions.add(tracked);
  }

  hasPendingTransitions(): boolean {
    return this.transitions.size > 0;
  }

  async flush(): Promise<void> {
    while (this.transitions.size > 0) {
      await Promise.all([...this.transitions]);
    }
  }

  reportError(pluginId: string, phase: string, err: unknown): void {
    if (this.onErrorHandler) {
      this.onErrorHandler(pluginId, phase, err);
    } else {
      console.error(`[plugin:${pluginId}] error in ${phase}:`, err);
    }
  }

  createContext(fiber: Fiber): PluginRuntimeContext {
    return createFiberContext(fiber, this);
  }

  onFiberDisposed(fiber: Fiber): void {
    if (this.fibers.get(fiber.id) === fiber) {
      this.fibers.delete(fiber.id);
    }
  }

  service<K extends ServiceKey>(name: K): ServiceValue<K> | undefined {
    return this.services.get(name);
  }

  provide<K extends ServiceKey>(name: K, impl: ServiceValue<K>, ownerId = "host"): Disposer {
    return this.services.provide(name, impl, ownerId);
  }

  plugin<TConfig = Record<string, unknown>>(
    def: PluginDefinition<TConfig>,
    config: TConfig = {} as TConfig,
  ): PluginFiberHandle {
    const id = def.id ?? def.name ?? `anon-${this.anonSeq++}`;
    return this.mountFiber(id, def, config, null);
  }

  async mount<TConfig = Record<string, unknown>>(
    id: string,
    def: PluginDefinition<TConfig>,
    config: TConfig = {} as TConfig,
  ): Promise<PluginFiberHandle> {
    return this.mountFast(id, def, config);
  }

  mountFast<TConfig = Record<string, unknown>>(
    id: string,
    def: PluginDefinition<TConfig>,
    config: TConfig = {} as TConfig,
  ): PluginFiberHandle | Promise<PluginFiberHandle> {
    const existing = this.fibers.get(id);
    if (existing) {
      return existing.dispose().then(async () => {
        const fiber = new Fiber(id, def as PluginDefinition<unknown>, config, this, null);
        this.fibers.set(id, fiber);
        await fiber.start();
        return fiber;
      });
    }
    const fiber = new Fiber(id, def as PluginDefinition<unknown>, config, this, null);
    this.fibers.set(id, fiber);
    const pending = fiber.startFast();
    return pending ? pending.then(() => fiber) : fiber;
  }

  mountChild<TConfig>(
    parent: Fiber,
    def: PluginDefinition<TConfig>,
    config: TConfig,
  ): PluginFiberHandle {
    const id = def.id ?? `${parent.id}#${this.anonSeq++}`;
    return this.mountFiber(id, def, config, parent);
  }

  private mountFiber<TConfig>(
    id: string,
    def: PluginDefinition<TConfig>,
    config: TConfig,
    parent: Fiber | null,
  ): PluginFiberHandle {
    const fiber = new Fiber(id, def as PluginDefinition<unknown>, config, this, parent);
    if (!parent) {
      const existing = this.fibers.get(id);
      if (existing) {
        this.fibers.set(id, fiber);
        this.trackTransition(
          existing.dispose().then(() => {
            if (this.fibers.get(id) === fiber) {
              return fiber.start();
            }
            return undefined;
          }),
        );
        return fiber;
      }
      this.fibers.set(id, fiber);
    }
    this.trackTransition(fiber.start());
    return fiber;
  }

  getFiber(id: string): PluginFiberHandle | undefined {
    return this.fibers.get(id);
  }

  getFiberInstance(id: string): Fiber | undefined {
    return this.fibers.get(id);
  }

  listFibers(): PluginFiberHandle[] {
    return [...this.fibers.values()];
  }

  async disposeAll(): Promise<void> {
    const list = [...this.fibers.values()].reverse();
    for (const fiber of list) {
      await fiber.dispose();
    }
    this.fibers.clear();
  }
}

export function createKernel(options?: CreateKernelOptions): Kernel {
  return new Kernel(options);
}
