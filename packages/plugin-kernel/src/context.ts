import type { EventBus } from "./events.ts";
import type { Fiber } from "./fiber.ts";
import type { ServiceRegistry } from "./service.ts";
import type {
  Disposer,
  EventCallback,
  EventEmitter,
  EventKey,
  FiberState,
  InjectSpec,
  PluginDefinition,
  PluginFiberHandle,
  PluginLogger,
  PluginRuntimeContext,
  PluginScopeFilter,
  ServiceKey,
  ServiceValue,
} from "./types.ts";

export interface KernelContextBackend {
  readonly services: ServiceRegistry;
  readonly events: EventBus;
  mountChild<TConfig>(
    parent: Fiber,
    def: PluginDefinition<TConfig>,
    config: TConfig,
  ): PluginFiberHandle;
  createLogger(pluginId: string): PluginLogger;
}

export function createFiberContext(
  fiber: Fiber,
  backend: KernelContextBackend,
  filter?: PluginScopeFilter,
): PluginRuntimeContext {
  const logger = backend.createLogger(filter?.name ? `${fiber.id}:${filter.name}` : fiber.id);

  const emit: EventEmitter = backend.events;

  const ctx: PluginRuntimeContext = {
    get pluginId(): string {
      return fiber.id;
    },
    get state(): FiberState {
      return fiber.state;
    },
    logger,
    emit,

    service<K extends ServiceKey>(name: K): ServiceValue<K> | undefined {
      return backend.services.get(name);
    },

    require<K extends ServiceKey>(name: K): ServiceValue<K> {
      const impl = backend.services.get(name);
      if (impl === undefined) {
        throw new Error(`Plugin "${fiber.id}" requires service "${name}", which is unavailable`);
      }
      return impl;
    },

    hasService(name: ServiceKey): boolean {
      return backend.services.has(name);
    },

    provide<K extends ServiceKey>(name: K, impl: ServiceValue<K>): Disposer {
      fiber.recordProvidedService(name);
      const rawDispose = backend.services.provide(name, impl, fiber.id);
      return fiber.addDisposer(rawDispose);
    },

    on<K extends EventKey>(
      event: K,
      handler: EventCallback<K>,
      options?: { priority?: number },
    ): Disposer {
      const wrapped = filter?.predicate
        ? (((...args: unknown[]) => {
            if (!filter.predicate!(args[0])) return undefined;
            return (handler as (...a: unknown[]) => unknown)(...args);
          }) as EventCallback<K>)
        : handler;
      const rawDispose = backend.events.on(event, wrapped, options);
      return fiber.addDisposer(rawDispose);
    },

    once<K extends EventKey>(
      event: K,
      handler: EventCallback<K>,
      options?: { priority?: number },
    ): Disposer {
      if (!filter?.predicate) {
        const rawDispose = backend.events.once(event, handler, options);
        return fiber.addDisposer(rawDispose);
      }
      let unsub: Disposer = () => {};
      const wrapped = ((...args: unknown[]) => {
        if (!filter.predicate!(args[0])) return undefined;
        unsub();
        return (handler as (...a: unknown[]) => unknown)(...args);
      }) as EventCallback<K>;
      unsub = fiber.addDisposer(backend.events.on(event, wrapped, options));
      return unsub;
    },

    effect(fn: () => Disposer | undefined | Promise<Disposer | undefined>): Disposer {
      let active = true;
      let innerDispose: Disposer | undefined;
      const result = fn();
      if (result && typeof (result as PromiseLike<Disposer | undefined>).then === "function") {
        (result as Promise<Disposer | undefined>)
          .then((disposer) => {
            if (!active) {
              if (disposer) void disposer();
            } else {
              innerDispose = disposer;
            }
          })
          .catch((err) => {
            backend.createLogger(fiber.id).error("async effect failed", err);
          });
      } else {
        innerDispose = result as Disposer | undefined;
      }
      return fiber.addDisposer(() => {
        active = false;
        if (innerDispose) {
          const d = innerDispose;
          innerDispose = undefined;
          return d();
        }
      });
    },

    onDispose(fn: Disposer): Disposer {
      return fiber.addDisposer(fn);
    },

    plugin<TConfig = Record<string, unknown>>(
      def: PluginDefinition<TConfig>,
      config?: TConfig,
    ): PluginFiberHandle {
      return backend.mountChild(fiber, def, (config ?? {}) as TConfig);
    },

    inject(
      deps: InjectSpec,
      apply: (ctx: PluginRuntimeContext) => void | Promise<void>,
    ): PluginFiberHandle {
      return backend.mountChild(fiber, { inject: deps, apply }, {});
    },

    scope(nextFilter: PluginScopeFilter): PluginRuntimeContext {
      const combined: PluginScopeFilter = {
        name: nextFilter.name ?? filter?.name,
        predicate:
          filter?.predicate && nextFilter.predicate
            ? (p) => filter.predicate!(p) && nextFilter.predicate!(p)
            : (nextFilter.predicate ?? filter?.predicate),
      };
      return createFiberContext(fiber, backend, combined);
    },

    dispose(): Promise<void> {
      return fiber.dispose();
    },
  };

  return ctx;
}
