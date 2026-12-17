import type { Permission, RinD1Database, Role } from "@openrin/contracts";
import { dispatchWebhook, hasPermission, readSetting, SETTING_KEYS } from "@openrin/core";
import { createPluginKvStore, validatePluginTableName } from "@openrin/db";
import type {
  AiService,
  AuthService,
  CacheService,
  CronContext,
  CronService,
  DbService,
  EmailHandlerContext,
  EmailService,
  MarkdownService,
  NotificationDispatchFn,
  NotificationEventDefinition,
  NotificationProviderDefinition,
  NotifierService,
  QueueService,
  QueueTaskContext,
  RouterService,
  SettingsService,
  StorageService,
} from "@openrin/plugin-kernel/server";
import { resolveTaskQueue } from "./cf-bindings.ts";
import type { RinEnv, ServerEnv } from "./env.ts";
import type { Router } from "./router.ts";
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_STORAGE_S3,
  DEFAULT_WEBHOOK_CONFIG,
  type StoredAiConfig,
  type StoredStorageConfig,
  type StoredWebhookConfig,
} from "./settings-store.ts";
import { enqueueTask } from "./task-queue.ts";

function buildBlobPath(key: string): string {
  const encoded = key
    .split("/")
    .filter((seg) => seg.length > 0)
    .map((seg) =>
      encodeURIComponent(seg).replace(
        /[!'()*]/g,
        (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");
  return `/blob/${encoded}`;
}

export interface HostServiceState {
  db: D1Database;
  env?: RinEnv;
  pluginConfigs: Record<string, Record<string, unknown>>;
  cronHandlers: Map<string, (ctx: CronContext) => Promise<void>>;
  emailHandlers: Map<string, (ctx: EmailHandlerContext) => Promise<void> | void>;
  queueHandlers: Map<
    string,
    (data: Record<string, unknown>, ctx: QueueTaskContext) => Promise<void>
  >;
  preParsers: Array<(md: string) => string>;
  postRenderers: Array<(html: string, md: string) => string>;
  bumpCacheEpoch: () => Promise<number>;
  invalidateIsolate: () => void;
}

export function createHostServices(
  app: Router<ServerEnv>,
  state: HostServiceState,
): {
  db: DbService;
  settings: SettingsService;
  router: RouterService;
  cron: CronService;
  email: EmailService;
  queue: QueueService;
  markdown: MarkdownService;
  cache: CacheService;
  auth: AuthService;
  ai: AiService;
  storage: StorageService;
  notifier: NotifierService;
} {
  const dbService: DbService = {
    get raw() {
      return state.db as unknown as RinD1Database;
    },
    kv: (pluginId: string) => createPluginKvStore(state.db, pluginId),
    tableName: (pluginId: string, name: string) => validatePluginTableName(pluginId, name),
  };

  const settingsService: SettingsService = {
    get: <T = unknown>(key: string, fallback: T) => readSetting<T>(state.db, key, fallback),
    getPluginConfig: async <T = Record<string, unknown>>(pluginId: string): Promise<T> =>
      (state.pluginConfigs[pluginId] ?? {}) as T,
    bumpCacheEpoch: () => state.bumpCacheEpoch(),
  };

  const routerService: RouterService = {
    route: (prefix, sub) => app.routeDisposable(prefix, sub as unknown as Router<ServerEnv>),
    lazy: (prefix, loader) =>
      app.lazyDisposable(prefix, loader as unknown as () => Promise<Router<ServerEnv>>),
    use: (path, handler) => app.useDisposable(path, handler),
  };

  const cronService: CronService = {
    register: (id, handler) => {
      state.cronHandlers.set(id, handler);
      return () => {
        if (state.cronHandlers.get(id) === handler) {
          state.cronHandlers.delete(id);
        }
      };
    },
  };

  const emailService: EmailService = {
    register: (id, handler) => {
      state.emailHandlers.set(id, handler);
      return () => {
        if (state.emailHandlers.get(id) === handler) {
          state.emailHandlers.delete(id);
        }
      };
    },
  };

  const queueService: QueueService = {
    register: (taskType, handler) => {
      state.queueHandlers.set(taskType, handler);
      return () => {
        if (state.queueHandlers.get(taskType) === handler) {
          state.queueHandlers.delete(taskType);
        }
      };
    },
    enqueue: async (env, _execCtx, task) => {
      const rinEnv = (env && Object.keys(env).length > 0 ? env : state.env) as unknown as RinEnv;
      await enqueueTask(rinEnv, task);
      return "queue";
    },
  };

  const markdownService: MarkdownService = {
    registerPreParser: (fn) => {
      state.preParsers.push(fn);
      return () => {
        const idx = state.preParsers.indexOf(fn);
        if (idx !== -1) state.preParsers.splice(idx, 1);
      };
    },
    registerPostRenderer: (fn) => {
      state.postRenderers.push(fn);
      return () => {
        const idx = state.postRenderers.indexOf(fn);
        if (idx !== -1) state.postRenderers.splice(idx, 1);
      };
    },
    getHooks: () => ({
      beforeParse: state.preParsers,
      afterRender: state.postRenderers,
    }),
  };

  const cacheService: CacheService = {
    invalidateIsolate: () => {
      state.invalidateIsolate();
    },
  };

  const authService: AuthService = {
    hasPermission: (role: Role, permission: Permission) => hasPermission(role, permission),
  };

  const aiService: AiService = {
    async isConfigured() {
      const cfg = await readSetting<StoredAiConfig>(
        state.db,
        SETTING_KEYS.AI_CONFIG,
        DEFAULT_AI_CONFIG,
      );
      return Boolean(cfg.apiKey?.trim() || cfg.workersAiModel?.trim());
    },
    async generateText(prompt, options) {
      const cfg = await readSetting<StoredAiConfig>(
        state.db,
        SETTING_KEYS.AI_CONFIG,
        DEFAULT_AI_CONFIG,
      );
      const messages = options?.system
        ? [
            { role: "system" as const, content: options.system },
            { role: "user" as const, content: prompt },
          ]
        : [{ role: "user" as const, content: prompt }];
      const { runAiChatCompletion } = await import("./ai-provider.ts");
      const res = await runAiChatCompletion(state.db, state.env, {
        messages,
        maxTokens: options?.maxTokens,
        preloadedAiConfig: cfg,
      });
      return res.ok ? (res.text ?? null) : null;
    },
  };

  const storageService: StorageService = {
    getPublicUrl: (key) => buildBlobPath(key),
    async putObject(key, body, contentType) {
      const s3 = await readSetting<StoredStorageConfig>(
        state.db,
        SETTING_KEYS.STORAGE_S3,
        DEFAULT_STORAGE_S3,
      );
      if (!state.env) throw new Error("ServerEnv unavailable for storage write");
      const bytes =
        typeof body === "string"
          ? new TextEncoder().encode(body)
          : body instanceof Uint8Array
            ? body
            : new Uint8Array(body);
      const { putStorageObject } = await import("./storage.ts");
      await putStorageObject(state.env, s3, key, bytes, contentType);
    },
    async deleteObject(key) {
      const s3 = await readSetting<StoredStorageConfig>(
        state.db,
        SETTING_KEYS.STORAGE_S3,
        DEFAULT_STORAGE_S3,
      );
      if (!state.env) throw new Error("ServerEnv unavailable for storage delete");
      const { deleteStorageObject } = await import("./storage.ts");
      await deleteStorageObject(state.env, s3, key);
    },
  };

  const notificationProviders = new Map<string, NotificationProviderDefinition>();
  const notificationEvents = new Map<string, NotificationEventDefinition>();
  let notificationDispatcher: NotificationDispatchFn | null = null;

  const notifierService: NotifierService = {
    async notify(event, payload) {
      if (notificationDispatcher) {
        await notificationDispatcher(event, payload);
        return;
      }
      const webhookCfg = await readSetting<StoredWebhookConfig>(
        state.db,
        SETTING_KEYS.WEBHOOK_CONFIG,
        DEFAULT_WEBHOOK_CONFIG,
      );
      if (webhookCfg.url) {
        await dispatchWebhook(webhookCfg, event, payload);
      }
    },
    async enqueue(event, payload) {
      if (!state.env) return;
      const queue = resolveTaskQueue(state.env);
      if (!queue) return;
      await queue.binding.send({
        type: "notifications:dispatch",
        data: { event, payload },
      });
    },
    registerProvider(provider) {
      notificationProviders.set(provider.id, provider);
      return () => {
        if (notificationProviders.get(provider.id) === provider) {
          notificationProviders.delete(provider.id);
        }
      };
    },
    registerEvent(eventDef) {
      notificationEvents.set(eventDef.id, eventDef);
      return () => {
        if (notificationEvents.get(eventDef.id) === eventDef) {
          notificationEvents.delete(eventDef.id);
        }
      };
    },
    listProviders() {
      return [...notificationProviders.values()];
    },
    listEvents() {
      return [...notificationEvents.values()];
    },
    setDispatcher(dispatcher) {
      notificationDispatcher = dispatcher;
      return () => {
        if (notificationDispatcher === dispatcher) {
          notificationDispatcher = null;
        }
      };
    },
  };

  return {
    db: dbService,
    settings: settingsService,
    router: routerService,
    cron: cronService,
    email: emailService,
    queue: queueService,
    markdown: markdownService,
    cache: cacheService,
    auth: authService,
    ai: aiService,
    storage: storageService,
    notifier: notifierService,
  };
}
