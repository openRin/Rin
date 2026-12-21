import { type SupportedLocale, SupportedLocaleSchema } from "@openrin/contracts";
import * as v from "@openrin/contracts/validate";
import type { EntryStatus, EntryType } from "./entries.ts";
import type {
  AdminCreateCommentSchema,
  AdminFriendSchema,
  AnalyticsGranularity,
  AnalyticsGroupBy,
  ApplyFriendSchema,
  BatchCommentsSchema,
  CreateCommentSchema,
  ModerateCommentSchema,
  RecordVisitSchema,
  UpdateFriendSchema,
  UpsertMomentSchema,
} from "./modules.ts";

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
  dictEntries?: number;
  rawEvents?: number;
  uncompactedEvents?: number;
  legacyRows?: number;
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

export interface AnalyticsRecentEventDTO {
  id: number;
  ts: number;
  metric: "visit" | "comment";
  path: string;
  pageTitle?: string;
  region: string;
  ip: string;
  referer: string;
  refererKey: string;
}

export interface AnalyticsRecentEventsResponseDTO {
  items: AnalyticsRecentEventDTO[];
  hasMore: boolean;
  nextCursor: number | null;
  totalBuffered: number;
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
  entryIds: v.optional(
    v.pipe(v.array(v.pipe(v.number(), v.integer(), v.minValue(1))), v.maxLength(1000)),
  ),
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
  mode?: "sync" | "queue";
  queuedCount?: number;
  localizedCount: number;
  skippedCount: number;
  failedCount: number;
  results: LocalizeFriendAvatarItemResult[];
  cacheEpoch: number;
}

export const ReorderFriendSchema = v.object({
  id: v.pipe(v.number(), v.integer(), v.minValue(1)),
  beforeId: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))), null),
  afterId: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))), null),
});

export interface ReorderFriendResponse {
  ok: boolean;
  id: number;
  rankKey: string;
  rebalanced: boolean;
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
export type ReorderFriendInput = v.InferInput<typeof ReorderFriendSchema>;
export type RecordVisitInput = v.InferInput<typeof RecordVisitSchema>;
export type ImportMarkdownInput = v.InferInput<typeof ImportMarkdownSchema>;
export type ImportWordPressInput = v.InferInput<typeof ImportWordPressSchema>;
export type AiTranslateInput = v.InferInput<typeof AiTranslateSchema>;
export type BatchTranslateEntriesInput = v.InferInput<typeof BatchTranslateEntriesSchema>;
