import {
  type EntryFeatures,
  RENDER_MODES,
  type RenderMode,
  type SupportedLocale,
  SupportedLocaleSchema,
  type TocItem,
} from "@openrin/contracts";
import * as v from "@openrin/contracts/validate";

export const ENTRY_TYPES = ["post", "page"] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

export const ENTRY_STATUSES = ["draft", "published", "archived"] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

export interface TagDTO {
  id: number;
  slug: string;
  name: string;
  count?: number;
}

export interface CategorySummaryDTO {
  id: number;
  slug: string;
  name: string;
}

export interface CategoryDTO {
  id: number;
  slug: string;
  name: string;
  description: string;
  parentId: number | null;
  sortOrder: number;
  postCount: number;
  children?: CategoryDTO[];
}

export interface AuthorSummaryDTO {
  id: number;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface EntrySummaryDTO {
  id: number;
  slug: string;
  path?: string;
  type: EntryType;
  status: EntryStatus;
  pinned: boolean;
  listed: boolean;
  coverImage: string | null;
  coverBlurhash?: string | null;
  publishedAt: string | null;
  updatedAt: string;
  author: AuthorSummaryDTO;
  tags: TagDTO[];
  category?: CategorySummaryDTO | null;
  locale: SupportedLocale;
  requestedLocale: SupportedLocale;
  isFallbackLocale: boolean;
  availableLocales: SupportedLocale[];
  title: string;
  summary: string;
  aiSummary: string | null;
  readingTimeMinutes: number;
  isProtected: boolean;
  passwordHint?: string | null;
  allowRawHtml?: boolean;
}

export interface EntryDetailDTO extends EntrySummaryDTO {
  contentMd: string;
  renderedHtml: string;
  toc: TocItem[];
  features: EntryFeatures;
  renderVersion: number;
  renderMode: RenderMode;
}

export const TocItemSchema = v.object({
  id: v.string(),
  text: v.string(),
  depth: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(6)),
});

export const EntryFeaturesSchema = v.object({
  hasCode: v.boolean(),
  hasMath: v.boolean(),
  hasMermaid: v.boolean(),
  hasImages: v.boolean(),
});

export const UpsertTranslationSchema = v.object({
  locale: SupportedLocaleSchema,
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(240)),
  summary: v.optional(v.pipe(v.string(), v.maxLength(1000)), ""),
  aiSummary: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(2000)))),
  contentMd: v.string(),
  renderedHtml: v.optional(v.string()),
  toc: v.optional(v.array(TocItemSchema)),
  features: v.optional(EntryFeaturesSchema),
  renderVersion: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  renderMode: v.optional(v.picklist(RENDER_MODES)),
});

const ENTRY_SLUG_RE = /^(?:$|[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*)$/u;

export const UpsertEntrySchema = v.object({
  slug: v.optional(
    v.pipe(
      v.string(),
      v.trim(),
      v.maxLength(160),
      v.regex(ENTRY_SLUG_RE, "Slug may only contain letters, numbers, hyphens, or underscores"),
    ),
    "",
  ),
  type: v.optional(v.picklist(ENTRY_TYPES), "post"),
  status: v.optional(v.picklist(ENTRY_STATUSES), "draft"),
  pinned: v.optional(v.boolean(), false),
  listed: v.optional(v.boolean(), true),
  allowRawHtml: v.optional(v.boolean()),
  coverImage: v.optional(v.nullable(v.string()), null),
  publishedAt: v.optional(v.nullable(v.string()), null),
  password: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(128)))),
  passwordHint: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(200)))),
  tagSlugs: v.optional(v.array(v.string()), []),
  categoryId: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1)))),
  translations: v.pipe(v.array(UpsertTranslationSchema), v.minLength(1)),
});

const CATEGORY_SLUG_RE = /^(?:$|[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*)$/u;

export const CreateCategorySchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  slug: v.optional(
    v.pipe(
      v.string(),
      v.trim(),
      v.maxLength(120),
      v.regex(CATEGORY_SLUG_RE, "Slug may only contain letters, numbers, hyphens, or underscores"),
    ),
    "",
  ),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500)), ""),
  parentId: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1))), null),
  sortOrder: v.optional(v.pipe(v.number(), v.integer()), 0),
});

export const UpdateCategorySchema = v.object({
  name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80))),
  slug: v.optional(
    v.pipe(
      v.string(),
      v.trim(),
      v.minLength(1),
      v.maxLength(120),
      v.regex(CATEGORY_SLUG_RE, "Slug may only contain letters, numbers, hyphens, or underscores"),
    ),
  ),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
  parentId: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1)))),
  sortOrder: v.optional(v.pipe(v.number(), v.integer())),
});

export const UnlockEntrySchema = v.object({
  password: v.optional(v.pipe(v.string(), v.maxLength(128))),
  autoUnlock: v.optional(v.boolean()),
});

export interface UnlockEntryResponseDTO {
  ok: true;
  renderedHtml: string;
  toc: TocItem[];
  features: EntryFeatures;
  summary: string;
  aiSummary: string | null;
}

export const ENTRY_BATCH_ACTIONS = ["publish", "unpublish", "pin", "unpin", "delete"] as const;
export type EntryBatchAction = (typeof ENTRY_BATCH_ACTIONS)[number];

export const BatchEntriesSchema = v.object({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
    v.minLength(1),
    v.maxLength(200),
  ),
  action: v.picklist(ENTRY_BATCH_ACTIONS),
});

export interface BatchEntriesResponse {
  ok: boolean;
  action: EntryBatchAction;
  affectedCount: number;
  affectedIds: number[];
  cacheEpoch: number;
}

export type UpsertEntryInput = v.InferInput<typeof UpsertEntrySchema>;
export type UpsertTranslationInput = v.InferInput<typeof UpsertTranslationSchema>;
export type UnlockEntryInput = v.InferInput<typeof UnlockEntrySchema>;
export type BatchEntriesInput = v.InferInput<typeof BatchEntriesSchema>;
export type CreateCategoryInput = v.InferInput<typeof CreateCategorySchema>;
export type UpdateCategoryInput = v.InferInput<typeof UpdateCategorySchema>;
