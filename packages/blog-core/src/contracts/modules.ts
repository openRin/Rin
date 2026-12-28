import type { SupportedLocale } from "@openrin/contracts";
import * as v from "@openrin/contracts/validate";

export const COMMENT_STATUSES = ["pending", "approved", "rejected"] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

export interface CommentMetaItem {
  label: string;
  title?: string;
  key?: string;
}

export interface CommentImageDTO {
  id: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
}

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
  images?: CommentImageDTO[];
  meta?: CommentMetaItem[];
  pluginMeta?: Record<string, unknown>;
}

export interface AdminCommentDTO extends CommentDTO {
  entrySlug: string;
  entryTitle: string;
  entryType?: "post" | "page";
  guestEmail: string;
}

export const CommentImageUploadSchema = v.object({
  dataUrl: v.pipe(v.string(), v.trim(), v.minLength(24), v.maxLength(750_000)),
  width: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(8192)), 0),
  height: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(8192)), 0),
});

export type CommentImageUploadInput = v.InferOutput<typeof CommentImageUploadSchema>;

export const CreateCommentSchema = v.object({
  entryId: v.pipe(v.number(), v.integer(), v.minValue(1)),
  parentId: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))), null),
  guestName: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(64)), ""),
  guestEmail: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(120)), ""),
  guestWebsite: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240)), ""),
  content: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(4000)),
  turnstileToken: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(4096)), ""),
  images: v.optional(v.pipe(v.array(CommentImageUploadSchema), v.maxLength(4)), []),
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
  mediaBlurhashes?: Record<string, string>;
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
  rankKey?: string;
  createdAt: string;
}

function isHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const FriendAvatarUrlSchema = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(512));
const FriendHttpUrlSchema = v.pipe(
  v.string(),
  v.trim(),
  v.url(),
  v.check(isHttpUrl, "Only http:// and https:// URLs are allowed"),
);

export const ApplyFriendSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240)), ""),
  avatarUrl: FriendAvatarUrlSchema,
  siteUrl: FriendHttpUrlSchema,
  rssUrl: v.optional(v.nullable(FriendHttpUrlSchema), null),
  turnstileToken: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(4096)), ""),
});

export const AdminFriendSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240)), ""),
  avatarUrl: FriendAvatarUrlSchema,
  siteUrl: FriendHttpUrlSchema,
  rssUrl: v.optional(v.nullable(v.string()), null),
  status: v.optional(v.picklist(FRIEND_STATUSES), "approved"),
  sortOrder: v.optional(v.pipe(v.number(), v.integer()), 0),
});

export const UpdateFriendSchema = v.object({
  name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80))),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240))),
  avatarUrl: v.optional(FriendAvatarUrlSchema),
  siteUrl: v.optional(FriendHttpUrlSchema),
  rssUrl: v.optional(v.nullable(v.string())),
  status: v.optional(v.picklist(FRIEND_STATUSES)),
  sortOrder: v.optional(v.pipe(v.number(), v.integer())),
});

export interface SearchHitDTO {
  entryId: number;
  slug: string;
  path?: string;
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
    referer: v.optional(v.pipe(v.string(), v.maxLength(512))),
  }),
  v.check((val) => val.entryId !== undefined || Boolean(val.path), "entryId or path is required"),
);

export const ANALYTICS_GROUP_BY = ["metric", "page", "referer", "region", "ip"] as const;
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

const PositiveIntQuerySchema = v.pipe(
  v.union([v.number(), v.string()]),
  v.transform((val) => Number(val)),
  v.number(),
  v.integer(),
  v.minValue(1),
  v.maxValue(Number.MAX_SAFE_INTEGER),
);

export const AnalyticsTimeseriesQuerySchema = v.object({
  startAt: EpochSecondsQuerySchema,
  endAt: EpochSecondsQuerySchema,
  granularity: v.optional(v.picklist(ANALYTICS_GRANULARITIES), "auto"),
  groupBy: v.optional(v.picklist(ANALYTICS_GROUP_BY), "metric"),
});

export const AnalyticsRecentEventsQuerySchema = v.object({
  limit: v.optional(
    v.pipe(
      v.union([v.number(), v.string()]),
      v.transform((val) => Number(val)),
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(100),
    ),
    50,
  ),
  beforeId: v.optional(PositiveIntQuerySchema),
  metric: v.optional(v.picklist(["all", "visit", "comment"]), "all"),
  search: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(128)), ""),
});

export * from "./modules-extra.ts";
