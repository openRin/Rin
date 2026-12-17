import type { EntryStatus, EntryType } from "./entries.ts";
import { type SupportedLocale, SupportedLocaleSchema } from "./locales.ts";
import * as v from "./validate.ts";

export const COMMENT_STATUSES = ["pending", "approved", "rejected"] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

export interface CommentDTO {
  id: number;
  entryId: number;
  parentId: number | null;
  authorName: string;
  authorAvatar: string | null;
  authorWebsite: string | null;
  isRegisteredUser: boolean;
  content: string;
  status: CommentStatus;
  createdAt: string;
}

export interface AdminCommentDTO extends CommentDTO {
  entrySlug: string;
  entryTitle: string;
  guestEmail: string;
}

export const CreateCommentSchema = v.object({
  entryId: v.pipe(v.number(), v.integer(), v.minValue(1)),
  parentId: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))), null),
  guestName: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64)), ""),
  guestEmail: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(120)), ""),
  guestWebsite: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240)), ""),
  content: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000)),
  turnstileToken: v.optional(v.pipe(v.string(), v.trim()), ""),
});

export const ModerateCommentSchema = v.object({
  status: v.optional(v.picklist(COMMENT_STATUSES)),
  content: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000))),
  guestName: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64))),
  guestEmail: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(120))),
  guestWebsite: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240))),
  createdAt: v.optional(v.pipe(v.string(), v.trim(), v.minLength(4), v.maxLength(64))),
});

export const AdminCreateCommentSchema = v.object({
  entryId: v.pipe(v.number(), v.integer(), v.minValue(1)),
  parentId: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))), null),
  userId: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))), null),
  guestName: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64)), ""),
  guestEmail: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(120)), ""),
  guestWebsite: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240)), ""),
  content: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000)),
  status: v.optional(v.picklist(COMMENT_STATUSES), "approved"),
  createdAt: v.optional(v.pipe(v.string(), v.trim(), v.minLength(4), v.maxLength(64))),
});

export const COMMENT_BATCH_ACTIONS = ["approve", "reject", "delete"] as const;
export type CommentBatchAction = (typeof COMMENT_BATCH_ACTIONS)[number];

export const BatchCommentsSchema = v.object({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
    v.minLength(1),
    v.maxLength(200),
  ),
  action: v.picklist(COMMENT_BATCH_ACTIONS),
});

export interface BatchCommentsResponse {
  ok: boolean;
  action: CommentBatchAction;
  affectedCount: number;
  affectedIds: number[];
  cacheEpoch: number;
}

export interface MomentTranslationDTO {
  contentMd: string;
  renderedHtml: string;
}

export type MomentTranslationsMap = Partial<Record<SupportedLocale, MomentTranslationDTO>>;

export interface MomentDTO {
  id: number;
  authorId: number;
  authorName: string;
  authorAvatar: string | null;
  contentMd: string;
  renderedHtml: string;
  media: string[];
  translations?: MomentTranslationsMap;
  createdAt: string;
  updatedAt: string;
}

export const UpsertMomentSchema = v.object({
  contentMd: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(5000)),
  renderedHtml: v.optional(v.string()),
  media: v.optional(v.array(v.string()), []),
  translations: v.optional(
    v.record(
      v.string(),
      v.object({
        contentMd: v.pipe(v.string(), v.trim(), v.maxLength(5000)),
        renderedHtml: v.optional(v.string()),
      }),
    ),
    {},
  ),
});

export const FRIEND_STATUSES = ["pending", "approved", "rejected"] as const;
export type FriendStatus = (typeof FRIEND_STATUSES)[number];

export interface AdminCommentEntrySummaryDTO {
  entryId: number;
  entrySlug: string;
  entryTitle: string;
  entryType: "post" | "page";
  totalCount: number;
  pendingCount: number;
  approvedCount: number;
  rejectedCount: number;
  latestCommentAt: string;
}

export interface FriendDTO {
  id: number;
  name: string;
  description: string;
  avatarUrl: string;
  siteUrl: string;
  rssUrl: string | null;
  status: FriendStatus;
  healthStatus: string;
  lastCheckedAt: string | null;
  sortOrder: number;
  createdAt: string;
}

const FriendAvatarUrlSchema = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(512));

export const ApplyFriendSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240)), ""),
  avatarUrl: FriendAvatarUrlSchema,
  siteUrl: v.pipe(v.string(), v.trim(), v.url()),
  rssUrl: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.url())), null),
  turnstileToken: v.optional(v.pipe(v.string(), v.trim()), ""),
});

export const AdminFriendSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240)), ""),
  avatarUrl: FriendAvatarUrlSchema,
  siteUrl: v.pipe(v.string(), v.trim(), v.url()),
  rssUrl: v.optional(v.nullable(v.string()), null),
  status: v.optional(v.picklist(FRIEND_STATUSES), "approved"),
  sortOrder: v.optional(v.pipe(v.number(), v.integer()), 0),
});

export const UpdateFriendSchema = v.object({
  name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80))),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240))),
  avatarUrl: v.optional(FriendAvatarUrlSchema),
  siteUrl: v.optional(v.pipe(v.string(), v.trim(), v.url())),
  rssUrl: v.optional(v.nullable(v.string())),
  status: v.optional(v.picklist(FRIEND_STATUSES)),
  sortOrder: v.optional(v.pipe(v.number(), v.integer())),
});

export interface SearchHitDTO {
  entryId: number;
  slug: string;
  type: "post" | "page";
  locale: SupportedLocale;
  title: string;
  summary: string;
  snippet: string;
  publishedAt: string | null;
}

export interface SearchResponseDTO {
  query: string;
  items: SearchHitDTO[];
  total?: number;
}

export interface EntryStatsDTO {
  entryId: number;
  pv: number;
  uv: number;
}

export const RecordVisitSchema = v.pipe(
  v.object({
    entryId: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
    path: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(256))),
  }),
  v.check((val) => val.entryId !== undefined || Boolean(val.path), "entryId or path is required"),
);

export const ANALYTICS_GROUP_BY = ["metric", "page", "region", "ip"] as const;
export type AnalyticsGroupBy = (typeof ANALYTICS_GROUP_BY)[number];

export const ANALYTICS_GRANULARITIES = ["auto", "5m", "1h", "6h", "1d"] as const;
export type AnalyticsGranularity = (typeof ANALYTICS_GRANULARITIES)[number];

const EpochSecondsQuerySchema = v.pipe(
  v.union([v.number(), v.string()]),
  v.transform((val) => Number(val)),
  v.number(),
  v.integer(),
  v.minValue(0),
);

export const AnalyticsTimeseriesQuerySchema = v.object({
  startAt: EpochSecondsQuerySchema,
  endAt: EpochSecondsQuerySchema,
  granularity: v.optional(v.picklist(ANALYTICS_GRANULARITIES), "auto"),
  groupBy: v.optional(v.picklist(ANALYTICS_GROUP_BY), "metric"),
});

export interface AnalyticsSeriesDTO {
  id: string;
  label: string;
  sublabel?: string;
  total: number;
  values: number[];
  isOther?: boolean;
}

export interface AnalyticsMetricChartDTO {
  total: number;
  series: AnalyticsSeriesDTO[];
}

export interface AnalyticsStorageStatsDTO {
  totalRows: number;
  estimatedBytes: number;
  tiers: {
    fine5m: number;
    hourly1h: number;
    daily1d: number;
  };
  lastCompactedAt: string | null;
  lastPrunedRows: number;
}

export interface AnalyticsTimeseriesResponseDTO {
  startAt: number;
  endAt: number;
  bucketSeconds: number;
  granularity: AnalyticsGranularity;
  groupBy: AnalyticsGroupBy;
  timestamps: number[];
  visits: AnalyticsMetricChartDTO;
  comments: AnalyticsMetricChartDTO;
  storage: AnalyticsStorageStatsDTO;
}

export interface AnalyticsCompactResponseDTO {
  ok: boolean;
  rolled5mTo1h: number;
  rolled1hTo1d: number;
  prunedExpired: number;
  foldedTailRows: number;
  prunedOverflowRows: number;
  storage: AnalyticsStorageStatsDTO;
}

export interface AnalyticsOverviewDTO {
  totalPv: number;
  totalEntries: number;
  publishedEntries: number;
  pendingComments: number;
  pendingFriends: number;
  topEntries: Array<{
    entryId: number;
    slug: string;
    type?: EntryType;
    status?: EntryStatus;
    title: string;
    pv: number;
    uv: number;
  }>;
}

export interface ImportResultDTO {
  importedEntries: number;
  importedMoments: number;
  importedFriends: number;
  importedComments: number;
  importedMedia?: number;
  skipped: number;
  errors: string[];
}

export const ImportMarkdownItemSchema = v.object({
  filename: v.optional(v.string()),
  content: v.pipe(v.string(), v.minLength(1)),
  locale: v.optional(SupportedLocaleSchema),
  type: v.optional(v.picklist(["post", "page"]), "post"),
});

export const ImportMarkdownSchema = v.object({
  items: v.pipe(v.array(ImportMarkdownItemSchema), v.minLength(1), v.maxLength(200)),
});

export const ImportWordPressSchema = v.object({
  xml: v.pipe(v.string(), v.minLength(1)),
  locale: v.optional(SupportedLocaleSchema),
});

export const AiTranslateSchema = v.object({
  kind: v.picklist(["entry", "moment"]),
  sourceLocale: SupportedLocaleSchema,
  targetLocale: SupportedLocaleSchema,
  title: v.optional(v.string(), ""),
  summary: v.optional(v.string(), ""),
  aiSummary: v.optional(v.string(), ""),
  contentMd: v.optional(v.pipe(v.string(), v.maxLength(50000)), ""),
  blocks: v.optional(v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(80))),
  instructions: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500)), ""),
});

export interface AiTranslateResponse {
  ok: boolean;
  title?: string;
  summary?: string;
  aiSummary?: string;
  contentMd?: string;
  blocks?: string[];
  reason?: string;
}

export const BatchTranslateEntriesSchema = v.object({
  entryIds: v.optional(v.array(v.pipe(v.number(), v.integer(), v.minValue(1)))),
  type: v.optional(v.picklist(["post", "page"])),
  targetLocales: v.optional(v.pipe(v.array(SupportedLocaleSchema), v.minLength(1))),
  overwrite: v.optional(v.boolean(), false),
  clientDriven: v.optional(v.boolean(), false),
});

export type BatchTranslateMode = "queue" | "async" | "browser";

export interface BatchTranslateTaskDTO {
  entryId: number;
  sourceLocale: SupportedLocale;
  targetLocale: SupportedLocale;
  overwrite: boolean;
}

export const BatchTranslateStepSchema = v.object({
  jobId: v.pipe(v.string(), v.trim(), v.minLength(1)),
  entryId: v.pipe(v.number(), v.integer(), v.minValue(1)),
  sourceLocale: SupportedLocaleSchema,
  targetLocale: SupportedLocaleSchema,
  overwrite: v.optional(v.boolean(), false),
});

export type BatchTranslateStepInput = v.InferInput<typeof BatchTranslateStepSchema>;

export interface BatchTranslateStepResponse {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  job: BatchTranslateJobStatus | null;
}

export interface BatchTranslateJobStatus {
  id: string;
  mode: BatchTranslateMode;
  status: "running" | "completed" | "failed";
  total: number;
  completed: number;
  failed: number;
  skipped: number;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  lastError?: string;
}

export interface BatchTranslateEntriesResponse {
  ok: boolean;
  mode: BatchTranslateMode;
  jobId: string;
  queuedTasks: number;
  entryCount: number;
  targetLocales: SupportedLocale[];
  pendingTasks?: BatchTranslateTaskDTO[];
}

export interface BatchTranslateStatusResponse {
  job: BatchTranslateJobStatus | null;
  queueBound: boolean;
}

export const FRIEND_BATCH_ACTIONS = ["approve", "reject", "delete"] as const;
export type FriendBatchAction = (typeof FRIEND_BATCH_ACTIONS)[number];

export const BatchFriendsSchema = v.object({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
    v.minLength(1),
    v.maxLength(200),
  ),
  action: v.picklist(FRIEND_BATCH_ACTIONS),
});

export interface BatchFriendsResponse {
  ok: boolean;
  action: FriendBatchAction;
  affectedCount: number;
  affectedIds: number[];
  cacheEpoch: number;
}

export const LocalizeFriendAvatarsSchema = v.object({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
    v.minLength(1),
    v.maxLength(50),
  ),
});

export interface LocalizeFriendAvatarItemResult {
  id: number;
  status: "localized" | "skipped" | "failed";
  avatarUrl?: string;
  reason?: string;
}

export interface LocalizeFriendAvatarsResponse {
  ok: boolean;
  localizedCount: number;
  skippedCount: number;
  failedCount: number;
  results: LocalizeFriendAvatarItemResult[];
  cacheEpoch: number;
}

export const MOMENT_BATCH_ACTIONS = ["delete"] as const;
export type MomentBatchAction = (typeof MOMENT_BATCH_ACTIONS)[number];

export const BatchMomentsSchema = v.object({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
    v.minLength(1),
    v.maxLength(200),
  ),
  action: v.picklist(MOMENT_BATCH_ACTIONS),
});

export interface BatchMomentsResponse {
  ok: boolean;
  action: MomentBatchAction;
  affectedCount: number;
  affectedIds: number[];
  cacheEpoch: number;
}

export type CreateCommentInput = v.InferInput<typeof CreateCommentSchema>;
export type AdminCreateCommentInput = v.InferInput<typeof AdminCreateCommentSchema>;
export type ModerateCommentInput = v.InferInput<typeof ModerateCommentSchema>;
export type BatchCommentsInput = v.InferInput<typeof BatchCommentsSchema>;
export type UpsertMomentInput = v.InferInput<typeof UpsertMomentSchema>;
export type BatchMomentsInput = v.InferInput<typeof BatchMomentsSchema>;
export type ApplyFriendInput = v.InferInput<typeof ApplyFriendSchema>;
export type AdminFriendInput = v.InferInput<typeof AdminFriendSchema>;
export type UpdateFriendInput = v.InferInput<typeof UpdateFriendSchema>;
export type BatchFriendsInput = v.InferInput<typeof BatchFriendsSchema>;
export type LocalizeFriendAvatarsInput = v.InferInput<typeof LocalizeFriendAvatarsSchema>;
export type RecordVisitInput = v.InferInput<typeof RecordVisitSchema>;
export type ImportMarkdownInput = v.InferInput<typeof ImportMarkdownSchema>;
export type ImportWordPressInput = v.InferInput<typeof ImportWordPressSchema>;
export type AiTranslateInput = v.InferInput<typeof AiTranslateSchema>;
export type BatchTranslateEntriesInput = v.InferInput<typeof BatchTranslateEntriesSchema>;
