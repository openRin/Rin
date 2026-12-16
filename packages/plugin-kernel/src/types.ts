/**
 * Augmentable service registry map.
 * Third-party plugins can extend this via `declare module "@openrin/plugin-kernel"`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: Intentionally augmentable by plugins
export interface Services {}

/**
 * Augmentable event registry map.
 * Values are callback signatures `(payload) => result`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: Intentionally augmentable by plugins
export interface Events {}

export type ServiceKey = (keyof Services & string) | (string & {});
export type ServiceValue<K extends string> = K extends keyof Services ? Services[K] : unknown;

export type EventKey = (keyof Events & string) | (string & {});
export type EventCallback<K extends string> = K extends keyof Events
  ? Events[K]
  : (payload?: unknown) => unknown;

export type FiberState = "pending" | "active" | "disposing" | "disposed" | "failed";

export type Disposer = () => void | Promise<void>;

export type InjectSpec =
  | readonly string[]
  | {
      readonly required?: readonly string[];
      readonly optional?: readonly string[];
    };

export interface NormalizedInject {
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

export interface PluginLogger {
  debug: (message: string, data?: unknown) => void;
  info: (message: string, data?: unknown) => void;
  warn: (message: string, data?: unknown) => void;
  error: (message: string, data?: unknown) => void;
}

export interface PluginScopeFilter {
  readonly name?: string;
  readonly predicate?: (payload: unknown) => boolean;
}

export interface PluginRuntimeContext {
  readonly pluginId: string;
  readonly state: FiberState;
  readonly logger: PluginLogger;
  service<K extends ServiceKey>(name: K): ServiceValue<K> | undefined;
  require<K extends ServiceKey>(name: K): ServiceValue<K>;
  hasService(name: ServiceKey): boolean;
  provide<K extends ServiceKey>(name: K, impl: ServiceValue<K>): Disposer;
  on<K extends EventKey>(
    event: K,
    handler: EventCallback<K>,
    options?: { priority?: number },
  ): Disposer;
  once<K extends EventKey>(
    event: K,
    handler: EventCallback<K>,
    options?: { priority?: number },
  ): Disposer;
  readonly emit: EventEmitter;
  effect(fn: () => Disposer | undefined | Promise<Disposer | undefined>): Disposer;
  onDispose(fn: Disposer): Disposer;
  plugin<TConfig = Record<string, unknown>>(
    def: PluginDefinition<TConfig>,
    config?: TConfig,
  ): PluginFiberHandle;
  inject(
    deps: InjectSpec,
    apply: (ctx: PluginRuntimeContext) => void | Promise<void>,
  ): PluginFiberHandle;
  scope(filter: PluginScopeFilter): PluginRuntimeContext;
  dispose(): Promise<void>;
}

export interface EventEmitter {
  parallel<K extends EventKey>(
    event: K,
    ...args: EventCallback<K> extends (...a: infer A) => unknown ? A : [unknown?]
  ): Promise<void>;
  serial<K extends EventKey>(
    event: K,
    ...args: EventCallback<K> extends (...a: infer A) => unknown ? A : [unknown?]
  ): Promise<void>;
  bail<K extends EventKey, R = unknown>(
    event: K,
    ...args: EventCallback<K> extends (...a: infer A) => unknown ? A : [unknown?]
  ): Promise<R | undefined>;
  waterfall<T>(event: EventKey, initialValue: T, meta?: unknown): Promise<T>;
}

export interface PluginDefinition<TConfig = Record<string, unknown>> {
  readonly id?: string;
  readonly name?: string;
  readonly inject?: InjectSpec;
  readonly apply: (ctx: PluginRuntimeContext, config: TConfig) => void | Promise<void>;
}

export interface PluginFiberHandle {
  readonly id: string;
  readonly state: FiberState;
  readonly error?: Error;
  readonly providedServices: readonly string[];
  readonly requiredServices: readonly string[];
  readonly optionalServices: readonly string[];
  dispose(): Promise<void>;
}

export interface ReconcilePluginEntry<TConfig = Record<string, unknown>> {
  readonly id: string;
  readonly defaultEnabled?: boolean;
  readonly locked?: boolean;
  readonly load: () => PluginDefinition<TConfig> | Promise<PluginDefinition<TConfig>>;
  readonly onDeactivate?: (ctx: PluginRuntimeContext) => void | Promise<void>;
}

export interface ReconcileSnapshotEntry {
  readonly id: string;
  readonly enabled: boolean;
  readonly state: FiberState | "disabled";
  readonly error?: string;
  readonly providedServices: readonly string[];
  readonly requiredServices: readonly string[];
  readonly optionalServices: readonly string[];
}

export function normalizeInject(inject?: InjectSpec): NormalizedInject {
  if (!inject) {
    return { required: [], optional: [] };
  }
  if (Array.isArray(inject)) {
    return { required: [...inject], optional: [] };
  }
  const obj = inject as { required?: readonly string[]; optional?: readonly string[] };
  return {
    required: obj.required ? [...obj.required] : [],
    optional: obj.optional ? [...obj.optional] : [],
  };
}

export function definePlugin<TConfig = Record<string, unknown>>(
  def: PluginDefinition<TConfig>,
): PluginDefinition<TConfig> {
  return def;
}
