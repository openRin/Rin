import "@openrin/plugin-kernel";
import type { RinD1Database, SupportedLocale } from "@openrin/contracts";
import type { CommentDTO } from "./contracts/modules.ts";
import type { MediaCollectLiveRefsPayload, MediaRewriteUrlsPayload } from "./events-media.ts";
import type { EventRequestContext } from "./request-context.ts";

export {
  appendCommentMeta,
  appendCommentMetaExtras,
  COMMENT_META_EXTRAS_KEY,
  resolveCommentMetaItems,
  sanitizeCommentMetaItems,
} from "./comment-meta.ts";
export * from "./events-media.ts";
export type { EventRequestCfProperties, EventRequestContext } from "./request-context.ts";

export interface EntryTranslationSnapshot {
  readonly locale: string;
  readonly title: string;
  readonly summary: string;
  readonly contentMd: string;
}

export interface EntryBeforeUpdateHookPayload {
  readonly db: RinD1Database;
  readonly env?: Record<string, unknown>;
  readonly entryId: number;
  readonly actorId: number;
  readonly nowIso?: string;
  readonly statements?: unknown[];
  readonly previousTranslations: readonly EntryTranslationSnapshot[];
  readonly nextTranslations: readonly EntryTranslationSnapshot[];
}

export interface EntryWriteBatchHookPayload {
  readonly db?: RinD1Database;
  readonly entryId: number;
  readonly entrySlug?: string;
  readonly isNew: boolean;
  readonly previousCategoryId?: number | null;
  readonly body: Record<string, unknown>;
  readonly pluginMeta?: Readonly<Record<string, unknown>>;
  readonly nowIso: string;
  readonly statements: unknown[];
}

export interface CommentsHydrateBatchPlanHookPayload {
  readonly db: RinD1Database;
  readonly scope: "public" | "admin";
  readonly entryId?: number;
  /** Subscribers building `IN (...)` queries should chunk IDs at <= 80 for D1 parameter limits. */
  readonly commentIds: readonly number[];
  readonly statements: unknown[];
  readonly applyResults: Array<
    (
      results: ReadonlyArray<{ results?: unknown[] }>,
      offset: number,
      comments: Array<Record<string, unknown>>,
    ) => number
  >;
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

export interface SitemapBatchPlanHookPayload {
  readonly db: RinD1Database;
  readonly statements: unknown[];
  readonly applyResults: Array<
    (
      results: ReadonlyArray<{ results?: unknown[] }>,
      offset: number,
      urls: SitemapUrlItem[],
    ) => number
  >;
}

export interface EntryPlainTextRow {
  readonly translationId: number;
  readonly entryId: number;
  readonly locale: string;
  readonly plainText: string;
}

export interface EntryPlainTextUpdatedPayload {
  readonly db: RinD1Database;
  readonly rows: readonly EntryPlainTextRow[];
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

declare module "@openrin/plugin-kernel" {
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
      readonly pluginMeta?: Readonly<Record<string, unknown>>;
    }) => void | Promise<void>;
    "entry:before-update": (payload: EntryBeforeUpdateHookPayload) => void | Promise<void>;
    "entry:after-update": (payload: {
      readonly db?: RinD1Database;
      entryId: number;
      slug: string;
      type: string;
      status: string;
      skipFtsSync?: boolean;
      readonly pluginMeta?: Readonly<Record<string, unknown>>;
    }) => void | Promise<void>;
    "entry:after-publish": (payload: {
      readonly db?: RinD1Database;
      readonly env?: Record<string, unknown>;
      readonly defaultLocale?: string;
      readonly siteOrigin?: string;
      entryId: number;
      slug: string;
      title?: string;
      type: string;
    }) => void | Promise<void>;
    "entry:after-delete": (payload: {
      readonly db?: RinD1Database;
      entryId: number;
    }) => void | Promise<void>;
    "entry:after-batch": (payload: {
      readonly db: RinD1Database;
      readonly env?: Record<string, unknown>;
      readonly entryIds: readonly number[];
      readonly action: string;
    }) => void | Promise<void>;
    "entry:plain-text-updated": (payload: EntryPlainTextUpdatedPayload) => void | Promise<void>;
    "analytics:overview-batch": (
      payload: AnalyticsOverviewBatchHookPayload,
    ) => void | Promise<void>;
    "entries:filter": (payload: EntriesFilterHookPayload) => void | Promise<void>;
    "comments:hydrate-batch-plan": (
      payload: CommentsHydrateBatchPlanHookPayload,
    ) => void | Promise<void>;
    "comment:before-create": (payload: {
      entryId: number;
      content: string;
      guestName: string;
      guestEmail: string;
      readonly request?: EventRequestContext;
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
      referer?: string;
      siteOrigin?: string;
      readonly request?: EventRequestContext;
      readonly comment?: CommentDTO;
      readonly source?: "public" | "admin";
    }) => void | Promise<void>;
    "comment:after-moderate": (payload: {
      readonly db?: RinD1Database;
      commentId: number;
      readonly entryId?: number;
      status: string;
    }) => void | Promise<void>;
    "comment:after-delete": (payload: {
      readonly db?: RinD1Database;
      commentId: number;
      readonly entryId?: number;
    }) => void | Promise<void>;
    "comment:after-batch": (payload: {
      readonly db: RinD1Database;
      readonly env?: Record<string, unknown>;
      readonly commentIds: readonly number[];
      readonly action: string;
    }) => void | Promise<void>;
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
    "media:after-upload": (payload: {
      assetId: number;
      key: string;
      url: string;
    }) => void | Promise<void>;
    "media:after-delete": (payload: { assetId: number; key: string }) => void | Promise<void>;
    "media:collect-live-refs": (payload: MediaCollectLiveRefsPayload) => void | Promise<void>;
    "media:rewrite-urls": (payload: MediaRewriteUrlsPayload) => void | Promise<void>;
    "feed:entries": (
      items: FeedEntryItem[],
      meta: { locale: SupportedLocale },
    ) => FeedEntryItem[] | Promise<FeedEntryItem[]>;
    "sitemap:batch-plan": (payload: SitemapBatchPlanHookPayload) => void | Promise<void>;
    "sitemap:urls": (urls: SitemapUrlItem[]) => SitemapUrlItem[] | Promise<SitemapUrlItem[]>;
    "public:entries-contributors": (contributors: unknown[]) => unknown[] | Promise<unknown[]>;
    "public:entry-contributors": (contributors: unknown[]) => unknown[] | Promise<unknown[]>;
  }
}
