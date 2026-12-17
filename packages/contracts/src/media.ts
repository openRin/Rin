import {
  type EntryFeatures,
  EntryFeaturesSchema,
  type EntryStatus,
  type EntryType,
  RENDER_MODES,
  type RenderMode,
  type TocItem,
  TocItemSchema,
} from "./entries.ts";
import type { SupportedLocale } from "./locales.ts";
import type { MediaVariantDTO, MediaVariantPreset } from "./media-variants.ts";
import * as v from "./validate.ts";

export interface AdminEntryTranslationSummary {
  locale: SupportedLocale;
  title: string;
  renderVersion: number;
  renderMode: RenderMode;
}

export interface AdminEntryListItemDTO {
  id: number;
  slug: string;
  type: EntryType;
  status: EntryStatus;
  pinned: boolean;
  listed: boolean;
  coverImage: string | null;
  publishedAt: string | null;
  updatedAt: string;
  authorId: number;
  authorName: string;
  translations: AdminEntryTranslationSummary[];
  tagSlugs: string[];
}

export interface AdminEntryTranslationDetailDTO {
  id: number;
  locale: SupportedLocale;
  title: string;
  summary: string;
  aiSummary: string | null;
  contentMd: string;
  renderedHtml: string;
  toc: TocItem[];
  features: EntryFeatures;
  renderVersion: number;
  renderMode: RenderMode;
}

export interface AdminEntryDetailDTO {
  id: number;
  slug: string;
  type: EntryType;
  status: EntryStatus;
  pinned: boolean;
  listed: boolean;
  coverImage: string | null;
  publishedAt: string | null;
  updatedAt: string;
  authorId: number;
  tagSlugs: string[];
  translations: AdminEntryTranslationDetailDTO[];
}

export interface StaleRenderItemDTO {
  entryId: number;
  slug: string;
  locale: SupportedLocale;
  title: string;
  contentMd: string;
  renderVersion: number;
  renderMode: RenderMode;
}

export interface StaleRendersResponse {
  items: StaleRenderItemDTO[];
  currentRenderVersion: number;
  outdatedCount: number;
  fallbackCount: number;
  minCachedVersion: number | null;
}

export const PatchTranslationRenderSchema = v.object({
  renderedHtml: v.string(),
  toc: v.optional(v.array(TocItemSchema)),
  features: v.optional(EntryFeaturesSchema),
  renderVersion: v.pipe(v.number(), v.integer(), v.minValue(1)),
  renderMode: v.optional(v.picklist(RENDER_MODES), "browser-full"),
});

export type MediaCategory = "entry" | "branding";

export type MediaReferenceKind =
  | "entry"
  | "moment"
  | "comment"
  | "friend"
  | "user_avatar"
  | "site_avatar"
  | "site_favicon"
  | "site_footer"
  | "friends_notice"
  | "setting";

export interface MediaReferenceDTO {
  kind: MediaReferenceKind;
  id?: number;
  label: string;
}

export interface MediaAssetDTO {
  id: number;
  key: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  storageBackend: "r2" | "s3";
  uploaderId: number | null;
  createdAt: string;
  referenceCount?: number;
  references?: MediaReferenceDTO[];
  categories?: MediaCategory[];
  variants?: MediaVariantDTO[];
}

export const BatchMediaCompressSchema = v.object({
  overwrite: v.optional(v.boolean(), false),
  assetIds: v.optional(v.array(v.pipe(v.number(), v.integer(), v.minValue(1)))),
});

export type BatchMediaCompressInput = v.InferInput<typeof BatchMediaCompressSchema>;

export const MEDIA_BATCH_ACTIONS = ["delete"] as const;
export type MediaBatchAction = (typeof MEDIA_BATCH_ACTIONS)[number];

export const BatchMediaSchema = v.object({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
    v.minLength(1),
    v.maxLength(200),
  ),
  action: v.picklist(MEDIA_BATCH_ACTIONS),
});

export interface BatchMediaResponse {
  ok: boolean;
  action: MediaBatchAction;
  affectedCount: number;
  affectedIds: number[];
  freedBytes: number;
}

export type BatchMediaInput = v.InferInput<typeof BatchMediaSchema>;

export interface CleanupUnusedMediaResponse {
  ok: boolean;
  deletedCount: number;
  deletedIds: number[];
  freedBytes: number;
}

export const UploadMediaJsonSchema = v.object({
  sourceUrl: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(2048))),
  dataBase64: v.optional(v.pipe(v.string(), v.trim())),
  mimeType: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(120))),
  filename: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(255))),
  width: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(16384))),
  height: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(16384))),
});

export type UploadMediaJsonInput = v.InferInput<typeof UploadMediaJsonSchema>;

export const PresignMediaVariantSchema = v.object({
  preset: v.picklist(["sm", "md", "lg"]),
  width: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(16384)),
  height: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(16384)),
  contentType: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120)),
  sizeBytes: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10 * 1024 * 1024)),
});

export const PresignMediaUploadSchema = v.object({
  filename: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(255))),
  contentType: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120)),
  sizeBytes: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10 * 1024 * 1024)),
  width: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(16384))),
  height: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(16384))),
  variants: v.optional(v.array(PresignMediaVariantSchema)),
});

export interface PresignedUploadTargetDTO {
  uploadUrl: string;
  headers: Record<string, string>;
  key: string;
  url: string;
}

export interface PresignedMediaVariantTargetDTO extends PresignedUploadTargetDTO {
  preset: MediaVariantPreset;
  width: number;
  height: number;
  contentType: string;
  sizeBytes: number;
}

export interface PresignMediaUploadResponse {
  mode: "s3-presigned" | "worker-signed";
  uploadUrl: string;
  headers: Record<string, string>;
  key: string;
  url: string;
  expiresAt: string;
  completeToken: string;
  variants: PresignedMediaVariantTargetDTO[];
}

export const CompleteMediaUploadSchema = v.object({
  completeToken: v.pipe(v.string(), v.trim(), v.minLength(1)),
});

export interface CompleteMediaUploadResponse {
  item: MediaAssetDTO;
}

export type PresignMediaUploadInput = v.InferInput<typeof PresignMediaUploadSchema>;
export type CompleteMediaUploadInput = v.InferInput<typeof CompleteMediaUploadSchema>;

export interface UnexpectedMediaFileDTO {
  key: string;
  url: string;
  sizeBytes: number;
  lastModified: string | null;
  etag?: string;
  storageBackend: "r2" | "s3";
  guessedMimeType: string;
  isImage: boolean;
}

export interface UnexpectedMediaListResponse {
  items: UnexpectedMediaFileDTO[];
  total: number;
  totalBytes: number;
  storageBackend: "r2" | "s3" | "none";
  prefix: string;
  truncated: boolean;
}

export const DeleteUnexpectedMediaSchema = v.object({
  keys: v.pipe(
    v.array(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(1024))),
    v.minLength(1),
    v.maxLength(200),
  ),
});

export type DeleteUnexpectedMediaInput = v.InferInput<typeof DeleteUnexpectedMediaSchema>;

export interface DeleteUnexpectedMediaResponse {
  ok: boolean;
  deletedCount: number;
  deletedKeys: string[];
  skippedIndexedKeys: string[];
  freedBytes: number;
}

export type PatchTranslationRenderInput = v.InferInput<typeof PatchTranslationRenderSchema>;
