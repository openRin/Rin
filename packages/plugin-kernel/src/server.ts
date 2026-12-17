import type {
  LocalizedMetaMap,
  MiddlewareHandler,
  Permission,
  RinD1Database,
  Role,
  Router,
  SupportedLocale,
  UserDTO,
} from "@openrin/contracts";
import type { PluginConfigField, PluginConfigSchema } from "./schema.ts";
import type { Disposer, InjectSpec, PluginDefinition, PluginRuntimeContext } from "./types.ts";

export type { PluginConfigField, PluginConfigSchema, PluginRuntimeContext };

export interface PluginMigration {
  readonly name: string;
  readonly sql: string;
  readonly ownedTables?: readonly string[];
}

export interface PluginKvStore {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<Array<{ key: string; value: unknown; updatedAt: string }>>;
}

export interface DbService {
  readonly raw: RinD1Database;
  kv(pluginId: string): PluginKvStore;
  tableName(pluginId: string, name: string): string;
}

export interface SettingsService {
  get<T = unknown>(key: string, fallback: T): Promise<T>;
  getPluginConfig<T = Record<string, unknown>>(pluginId: string): Promise<T>;
  bumpCacheEpoch(): Promise<number>;
}

export interface RouterService {
  route(prefix: string, sub: Router): Disposer;
  lazy(prefix: string, loader: () => Promise<Router>): Disposer;
  use(path: string, handler: MiddlewareHandler): Disposer;
}

export interface CronContext {
  readonly db: RinD1Database;
  readonly env: Record<string, unknown>;
  readonly controller: unknown;
  readonly execCtx: unknown;
}

export interface CronService {
  register(id: string, handler: (ctx: CronContext) => Promise<void>): Disposer;
}

export interface InboundEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
  reply?(message: unknown): Promise<unknown>;
}

export interface EmailHandlerContext {
  readonly db: RinD1Database;
  readonly env: Record<string, unknown>;
  readonly message: InboundEmailMessage;
  readonly execCtx: unknown;
}

export interface EmailService {
  register(id: string, handler: (ctx: EmailHandlerContext) => Promise<void> | void): Disposer;
}

export interface QueueTaskContext {
  readonly db: RinD1Database;
  readonly env: Record<string, unknown>;
  readonly attempts: number;
  readonly isFinalAttempt: boolean;
}

export interface QueueService {
  register(
    taskType: string,
    handler: (data: Record<string, unknown>, ctx: QueueTaskContext) => Promise<void>,
  ): Disposer;
  enqueue(
    env: Record<string, unknown>,
    execCtx: unknown,
    task: { type: string; data: Record<string, unknown> },
  ): Promise<"queue" | "async">;
}

export interface McpToolExecutionContext {
  readonly origin: string;
  readonly headers: Headers;
  readonly user: UserDTO | null;
  readonly authMode: "cookie" | "bearer" | "pat" | null;
  readonly sessionId: string | null;
  readonly db?: RinD1Database;
  readonly rawDb: RinD1Database;
  internalFetch(request: Request): Promise<Response>;
}

export interface McpToolResult {
  readonly data: unknown;
  readonly isError?: boolean;
  readonly mutated?: boolean;
  readonly cacheScope?: string;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly mutating: boolean;
  readonly anyPermissions?: readonly Permission[];
  execute(args: Record<string, unknown>, ctx: McpToolExecutionContext): Promise<McpToolResult>;
}

export interface McpApiToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string | ((args: Record<string, unknown>) => string);
  readonly mutating?: boolean;
  readonly anyPermissions?: readonly Permission[];
  readonly buildBody?: (args: Record<string, unknown>) => unknown;
}

export interface McpService {
  registerTool(def: McpToolDefinition): Disposer;
  registerApiTool(spec: McpApiToolSpec): Disposer;
  listTools(role: Role): McpToolDefinition[];
  executeTool(
    name: string,
    args: Record<string, unknown>,
    ctx: McpToolExecutionContext,
  ): Promise<McpToolResult | null>;
}

export interface MarkdownService {
  registerPreParser(fn: (markdown: string) => string): Disposer;
  registerPostRenderer(fn: (html: string, markdown: string) => string): Disposer;
  getHooks(): {
    beforeParse: Array<(markdown: string) => string>;
    afterRender: Array<(html: string, markdown: string) => string>;
  };
}

export interface CacheService {
  invalidateIsolate(): void;
}

export interface AuthService {
  hasPermission(role: Role, permission: Permission): boolean;
}

export interface AiService {
  generateText(
    prompt: string,
    options?: { system?: string; maxTokens?: number },
  ): Promise<string | null>;
  isConfigured(): Promise<boolean>;
}

export interface StorageService {
  getPublicUrl(key: string): string;
  putObject(
    key: string,
    body: ArrayBuffer | Uint8Array | string,
    contentType: string,
  ): Promise<void>;
  deleteObject(key: string): Promise<void>;
}

export interface NotificationEventDefinition {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly i18n?: LocalizedMetaMap;
  readonly variables?: readonly string[];
  readonly samplePayload?: Record<string, unknown>;
}

export interface NotificationSendContext {
  readonly event: string;
  readonly payload: Record<string, unknown>;
  readonly channelConfig: Record<string, unknown>;
  readonly rendered: {
    readonly subject: string;
    readonly html: string;
    readonly text: string;
    readonly jsonBody?: string;
  };
  readonly env: Record<string, unknown>;
  readonly db: RinD1Database;
  readonly siteName: string;
  readonly siteOrigin: string;
}

export interface NotificationSendResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly error?: string;
}

export interface NotificationProviderDefinition {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly category: "email" | "webhook" | "chat" | "custom";
  readonly i18n?: LocalizedMetaMap;
  readonly supportsSubject?: boolean;
  readonly supportsHtml?: boolean;
  readonly configSchema: PluginConfigSchema;
  readonly getRuntimeStatus?: (
    env: Record<string, unknown>,
  ) => { available: boolean; detail?: string } | Promise<{ available: boolean; detail?: string }>;
  send(ctx: NotificationSendContext): Promise<NotificationSendResult>;
}

export type NotificationDispatchFn = (
  event: string,
  payload: Record<string, unknown>,
) => Promise<void>;

export interface NotifierService {
  notify(event: string, payload: Record<string, unknown>): Promise<void>;
  enqueue?(event: string, payload: Record<string, unknown>): Promise<void>;
  registerProvider?(provider: NotificationProviderDefinition): Disposer;
  registerEvent?(event: NotificationEventDefinition): Disposer;
  listProviders?(): readonly NotificationProviderDefinition[];
  listEvents?(): readonly NotificationEventDefinition[];
  setDispatcher?(dispatcher: NotificationDispatchFn): Disposer;
}

export interface SearchService {
  search(query: string, options?: { locale?: SupportedLocale; limit?: number }): Promise<unknown[]>;
  reindexAll?(): Promise<number>;
}

export type InternalFetchService = (
  request: Request,
  env: unknown,
  execCtx?: unknown,
) => Response | Promise<Response>;

export interface AnalyticsService {
  recordVisit(input: {
    entryId?: number;
    path?: string;
    ip?: string;
    region?: string;
  }): Promise<void>;
}

export interface EntryWriteBatchHookPayload {
  readonly db?: RinD1Database;
  readonly entryId: number;
  readonly isNew: boolean;
  readonly body: Record<string, unknown>;
  readonly nowIso: string;
  readonly statements: unknown[];
}

export interface AnalyticsOverviewBatchHookPayload {
  readonly db: RinD1Database;
  readonly statements: unknown[];
  readonly applyResults: Array<
    (results: ReadonlyArray<{ results?: unknown[] }>, offset: number) => Record<string, number>
  >;
}

export interface EntryHydrateBatchPlanHookPayload {
  readonly db: RinD1Database;
  readonly entryIds?: readonly number[];
  readonly whereClause?: string;
  readonly whereArgs?: readonly unknown[];
  readonly statements: unknown[];
  readonly applyResults: Array<
    (
      results: ReadonlyArray<{ results?: unknown[] }>,
      offset: number,
      entries: Array<Record<string, unknown>>,
    ) => number
  >;
}

export interface EntriesFilterHookPayload {
  readonly query: Record<string, string | undefined>;
  readonly conditions: string[];
  readonly params: unknown[];
}

export interface SitemapUrlItem {
  readonly path: string;
  readonly lastmod?: string | null;
  readonly changefreq?: string;
  readonly priority?: number;
}

export interface FeedEntryItem {
  readonly id: number;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly html: string;
  readonly url: string;
  readonly publishedAt: string;
  readonly authorName: string;
}

export interface PreserveSecretEntry {
  key: string;
  value: unknown;
  secretField: string;
}

export interface AdminSettingsSection {
  id: string;
  read(ctx: {
    byKey: ReadonlyMap<string, string>;
    env: Record<string, unknown>;
  }): Record<string, unknown>;
  write(ctx: {
    input: Record<string, unknown>;
    env: Record<string, unknown>;
    reqUrl: string;
    updates: Array<{ key: string; value: unknown; isPublic: boolean }>;
    preserveSecrets: PreserveSecretEntry[];
  }): void;
  afterWrite?(ctx: { env: Record<string, unknown>; db: unknown }): void | Promise<void>;
}

declare module "./types.ts" {
  interface Services {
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
    search: SearchService;
    analytics: AnalyticsService;
    internalFetch: InternalFetchService;
    mcp: McpService;
  }

  interface Events {
    "entry:before-create": (payload: { body: Record<string, unknown> }) => void | Promise<void>;
    "entry:write-batch": (payload: EntryWriteBatchHookPayload) => void | Promise<void>;
    "entry:hydrate-batch-plan": (payload: EntryHydrateBatchPlanHookPayload) => void | Promise<void>;
    "entry:after-create": (payload: {
      readonly db?: RinD1Database;
      entryId: number;
      slug: string;
      type: string;
      status: string;
    }) => void | Promise<void>;
    "entry:before-update": (payload: {
      entryId: number;
      body: Record<string, unknown>;
    }) => void | Promise<void>;
    "entry:after-update": (payload: {
      readonly db?: RinD1Database;
      entryId: number;
      slug: string;
      type: string;
      status: string;
    }) => void | Promise<void>;
    "entry:after-publish": (payload: {
      readonly db?: RinD1Database;
      readonly env?: Record<string, unknown>;
      readonly defaultLocale?: string;
      entryId: number;
      slug: string;
      type: string;
    }) => void | Promise<void>;
    "entry:after-delete": (payload: {
      readonly db?: RinD1Database;
      entryId: number;
    }) => void | Promise<void>;
    "entry:after-batch": (payload: {
      readonly db: RinD1Database;
      readonly entryIds: readonly number[];
      readonly action: string;
    }) => void | Promise<void>;
    "analytics:overview-batch": (
      payload: AnalyticsOverviewBatchHookPayload,
    ) => void | Promise<void>;
    "entries:filter": (payload: EntriesFilterHookPayload) => void | Promise<void>;
    "comment:before-create": (payload: {
      entryId: number;
      content: string;
      guestName: string;
      guestEmail: string;
    }) =>
      | { reject?: boolean; reason?: string }
      | undefined
      | Promise<{ reject?: boolean; reason?: string } | undefined>;
    "comment:after-create": (payload: {
      readonly db?: RinD1Database;
      readonly env?: Record<string, unknown>;
      commentId: number;
      entryId: number;
      status: string;
      authorName: string;
      pagePath?: string;
      ip?: string;
      region?: string;
    }) => void | Promise<void>;
    "comment:after-moderate": (payload: {
      commentId: number;
      status: string;
    }) => void | Promise<void>;
    "comment:after-delete": (payload: { commentId: number }) => void | Promise<void>;
    "moment:after-create": (payload: { momentId: number }) => void | Promise<void>;
    "moment:after-delete": (payload: { momentId: number }) => void | Promise<void>;
    "friend:before-apply": (payload: {
      name: string;
      siteUrl: string;
    }) =>
      | { reject?: boolean; reason?: string }
      | undefined
      | Promise<{ reject?: boolean; reason?: string } | undefined>;
    "friend:after-apply": (payload: {
      friendId: number;
      name: string;
      siteUrl: string;
    }) => void | Promise<void>;
    "friend:after-moderate": (payload: {
      friendId: number;
      status: string;
    }) => void | Promise<void>;
    "auth:after-login": (payload: { userId: number; method: string }) => void | Promise<void>;
    "user:after-create": (payload: { userId: number; role: string }) => void | Promise<void>;
    "user:after-role-change": (payload: { userId: number; role: string }) => void | Promise<void>;
    "media:after-upload": (payload: {
      assetId: number;
      key: string;
      url: string;
    }) => void | Promise<void>;
    "media:after-delete": (payload: { assetId: number; key: string }) => void | Promise<void>;
    "feed:entries": (
      items: FeedEntryItem[],
      meta: { locale: SupportedLocale },
    ) => FeedEntryItem[] | Promise<FeedEntryItem[]>;
    "sitemap:urls": (urls: SitemapUrlItem[]) => SitemapUrlItem[] | Promise<SitemapUrlItem[]>;
    "public:entries-contributors": (contributors: unknown[]) => unknown[] | Promise<unknown[]>;
    "public:entry-contributors": (contributors: unknown[]) => unknown[] | Promise<unknown[]>;
    "markdown:before-parse": (markdown: string) => string | Promise<string>;
    "markdown:after-render": (html: string, meta: { markdown: string }) => string | Promise<string>;
    "settings:after-update": (payload: { keys: readonly string[] }) => void | Promise<void>;
    "admin:settings-sections": (
      sections: AdminSettingsSection[],
    ) => AdminSettingsSection[] | Promise<AdminSettingsSection[]>;
    "cache:invalidated": (payload: { epoch: number }) => void | Promise<void>;
    "plugin:activated": (payload: { pluginId: string }) => void | Promise<void>;
    "plugin:deactivated": (payload: { pluginId: string }) => void | Promise<void>;
  }
}

export interface ServerPluginDefinition<TConfig = Record<string, unknown>>
  extends PluginDefinition<TConfig> {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly version?: string;
  readonly defaultEnabled?: boolean;
  readonly inject?: InjectSpec;
  readonly configSchema?: PluginConfigSchema;
  readonly ownedTables?: readonly string[];
  readonly migrations?: readonly PluginMigration[];
  readonly onDeactivate?: (ctx: PluginRuntimeContext) => void | Promise<void>;
  readonly onUninstall?: (ctx: { db: RinD1Database; kv: PluginKvStore }) => void | Promise<void>;
}

export function defineServerPlugin<TConfig = Record<string, unknown>>(
  def: ServerPluginDefinition<TConfig>,
): ServerPluginDefinition<TConfig> {
  return def;
}
