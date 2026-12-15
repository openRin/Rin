import * as v from "valibot";
import { type SupportedLocale, SupportedLocaleSchema } from "./locales.ts";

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
  status: v.picklist(COMMENT_STATUSES),
});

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
}

export interface EntryStatsDTO {
  entryId: number;
  pv: number;
  uv: number;
}

export const RecordVisitSchema = v.object({
  entryId: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

export interface AnalyticsOverviewDTO {
  totalPv: number;
  totalEntries: number;
  publishedEntries: number;
  pendingComments: number;
  pendingFriends: number;
  topEntries: Array<{
    entryId: number;
    slug: string;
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

export type CreateCommentInput = v.InferInput<typeof CreateCommentSchema>;
export type ModerateCommentInput = v.InferInput<typeof ModerateCommentSchema>;
export type UpsertMomentInput = v.InferInput<typeof UpsertMomentSchema>;
export type ApplyFriendInput = v.InferInput<typeof ApplyFriendSchema>;
export type AdminFriendInput = v.InferInput<typeof AdminFriendSchema>;
export type UpdateFriendInput = v.InferInput<typeof UpdateFriendSchema>;
export type RecordVisitInput = v.InferInput<typeof RecordVisitSchema>;
export type ImportMarkdownInput = v.InferInput<typeof ImportMarkdownSchema>;
export type ImportWordPressInput = v.InferInput<typeof ImportWordPressSchema>;
export type AiTranslateInput = v.InferInput<typeof AiTranslateSchema>;
