export interface EdgeD1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta?: {
    changes?: number;
    last_row_id?: number;
    bookmark?: string;
    [key: string]: unknown;
  };
}

export interface EdgeD1PreparedStatement {
  bind(...values: unknown[]): EdgeD1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<EdgeD1Result<T>>;
  run<T = Record<string, unknown>>(): Promise<EdgeD1Result<T>>;
}

export interface EdgeD1Session {
  prepare(query: string): EdgeD1PreparedStatement;
  batch<T = Record<string, unknown>>(
    statements: EdgeD1PreparedStatement[],
  ): Promise<EdgeD1Result<T>[]>;
  getBookmark?(): string | null;
}

export interface EdgeD1Database {
  prepare(query: string): EdgeD1PreparedStatement;
  batch<T = Record<string, unknown>>(
    statements: EdgeD1PreparedStatement[],
  ): Promise<EdgeD1Result<T>[]>;
  exec?(query: string): Promise<unknown>;
  withSession?(constraintOrBookmark?: string): EdgeD1Session;
}

export interface EdgeR2Object {
  readonly key: string;
  readonly size: number;
  readonly etag: string;
  readonly httpEtag?: string;
  readonly uploaded?: Date;
  readonly httpMetadata?: {
    contentType?: string;
    cacheControl?: string;
  };
}

export interface EdgeR2ObjectBody extends EdgeR2Object {
  readonly body: ReadableStream<Uint8Array>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
  json<T = unknown>(): Promise<T>;
}

export interface EdgeR2ListResult {
  readonly objects: EdgeR2Object[];
  readonly truncated: boolean;
  readonly cursor?: string;
}

export interface EdgeR2Bucket {
  put(
    key: string,
    value: ReadableStream<Uint8Array> | ArrayBuffer | ArrayBufferView | string | Blob | null,
    options?: {
      httpMetadata?: { contentType?: string; cacheControl?: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<EdgeR2Object | null>;
  get(key: string): Promise<EdgeR2ObjectBody | null>;
  head(key: string): Promise<EdgeR2Object | null>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<EdgeR2ListResult>;
}

export interface EdgeQueue {
  send(message: unknown, options?: { delaySeconds?: number }): Promise<void>;
}

export interface EdgeQueueMessage<T = unknown> {
  readonly id: string;
  readonly body: T;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface EdgeMessageBatch<T = unknown> {
  readonly queue: string;
  readonly messages: ReadonlyArray<EdgeQueueMessage<T>>;
}

export interface EdgeExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export interface EdgeAssetsFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface EdgeScheduledController {
  readonly cron: string;
  readonly scheduledTime: number;
  noRetry?(): void;
}

export interface EdgeEnvBindings {
  DB?: EdgeD1Database;
  ASSETS?: EdgeAssetsFetcher;
  R2?: EdgeR2Bucket;
  MIRROR_R2?: EdgeR2Bucket;
  TASK_QUEUE?: EdgeQueue;
  [key: string]: unknown;
}

export interface PluginKvStore {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<Array<{ key: string; value: unknown; updatedAt: string }>>;
}
