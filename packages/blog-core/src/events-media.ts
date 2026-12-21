import type { MediaReferenceKind, RinD1Database } from "@openrin/contracts";

export interface LiveMediaRefRecord {
  readonly mediaKey: string;
  readonly kind: MediaReferenceKind;
  readonly id: number;
  readonly label: string;
}

export interface MediaLiveRefContributor {
  readonly id: string;
  readonly table?: string;
  readonly statements: unknown[];
  readonly parse: (
    results: ReadonlyArray<{ results?: unknown[] }>,
    offset: number,
  ) => LiveMediaRefRecord[];
}

export interface MediaRefsChunkHelpers {
  readonly extractReferencedMediaKeys: (texts: Iterable<string | null | undefined>) => string[];
  readonly compactExcerpt: (raw: string, maxLen?: number) => string;
}

export interface MediaRefsChunkContributor {
  readonly id: string;
  readonly collect: (params: {
    readonly db: RinD1Database;
    readonly limit: number;
    readonly offset: number;
    readonly afterId?: number;
    readonly helpers: MediaRefsChunkHelpers;
  }) => Promise<{
    readonly rows: Array<{
      readonly key: string;
      readonly kind: MediaReferenceKind;
      readonly id: number;
      readonly label: string;
    }>;
    readonly hasMore: boolean;
    readonly nextOffset: number;
    readonly nextAfterId: number;
    readonly processedCount?: number;
  }>;
  readonly scanAll?: (params: {
    readonly db: RinD1Database;
    readonly helpers: MediaRefsChunkHelpers;
  }) => Promise<LiveMediaRefRecord[]>;
}

export interface MediaCollectLiveRefsPayload {
  readonly db: RinD1Database;
  readonly liveContributors: MediaLiveRefContributor[];
  readonly chunkContributors: MediaRefsChunkContributor[];
}

export interface MediaRewriteUrlsOptions {
  readonly targetHost: string;
  readonly oldHosts: readonly string[];
  readonly siteOrigin: string;
}

export interface MediaRewriteUrlsHelpers {
  readonly rewriteSingleMediaUrl: (url: string, opts: MediaRewriteUrlsOptions) => string;
  readonly rewriteMediaUrlsInText: (text: string, opts: MediaRewriteUrlsOptions) => string;
  readonly rewriteJsonValueMediaUrls: (
    value: unknown,
    opts: MediaRewriteUrlsOptions,
    mode: "single" | "text",
  ) => unknown;
  readonly flushStatements: (db: RinD1Database, stmts: unknown[]) => Promise<void>;
}

export interface MediaLightRewriteContributor {
  readonly id: string;
  readonly run: (params: {
    readonly db: RinD1Database;
    readonly nowIso: string;
    readonly opts: MediaRewriteUrlsOptions;
    readonly helpers: MediaRewriteUrlsHelpers;
  }) => Promise<number>;
}

export interface MediaChunkRewriteContributor {
  readonly id: string;
  readonly run: (params: {
    readonly db: RinD1Database;
    readonly offset: number;
    readonly afterId?: number;
    readonly nowIso: string;
    readonly opts: MediaRewriteUrlsOptions;
    readonly helpers: MediaRewriteUrlsHelpers;
  }) => Promise<{
    readonly hasMore: boolean;
    readonly updated: number;
    readonly lastId?: number;
    readonly nextOffset: number;
  }>;
}

export interface MediaRewriteUrlsPayload {
  readonly db: RinD1Database;
  readonly lightContributors: MediaLightRewriteContributor[];
  readonly chunkContributors: MediaChunkRewriteContributor[];
}
