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

export type PluginMetaMap = Record<string, unknown>;

export const MAX_PLUGIN_META_KEYS = 32;
export const MAX_PLUGIN_META_BYTES = 65_536;
export const MAX_PLUGIN_META_DEPTH = 16;
const FORBIDDEN_PLUGIN_META_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const pluginMetaEncoder = new TextEncoder();

function hasSafePluginMetaTree(value: unknown, depth: number): boolean {
  if (depth > MAX_PLUGIN_META_DEPTH) return false;
  if (value === null || typeof value !== "object") return true;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!hasSafePluginMetaTree(item, depth + 1)) return false;
    }
    return true;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_PLUGIN_META_KEYS.has(key)) return false;
    if (!hasSafePluginMetaTree((value as Record<string, unknown>)[key], depth + 1)) return false;
  }
  return true;
}

export const PluginMetaSchema = v.pipe(
  v.unknown(),
  v.check(
    (val) =>
      typeof val === "object" &&
      val !== null &&
      !Array.isArray(val) &&
      Object.keys(val).length <= MAX_PLUGIN_META_KEYS,
    "Invalid pluginMeta: expected plain object with at most 32 top-level keys",
  ),
  v.transform((val) => val as Record<string, unknown>),
  v.record(v.pipe(v.string(), v.minLength(1), v.maxLength(64)), v.unknown()),
  v.check((val) => {
    if (!hasSafePluginMetaTree(val, 0)) return false;
    try {
      const serialized = JSON.stringify(val);
      if (serialized === undefined) return false;
      return pluginMetaEncoder.encode(serialized).byteLength <= MAX_PLUGIN_META_BYTES;
    } catch {
      return false;
    }
  }, "Invalid pluginMeta: max 32 keys, max depth 16, max 64 KB JSON, no forbidden keys"),
);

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
  pluginMeta?: PluginMetaMap;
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
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|([+-])(\d{2}):(\d{2}))$/i;

function isValidIsoTimestamp(raw: string): boolean {
  if (!raw) return true;
  const match = raw.match(ISO_DATETIME_RE);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return false;
  const utcCheck = new Date(0);
  utcCheck.setUTCFullYear(year, month - 1, day);
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return false;
  }
  if (match[8] !== "Z" && match[8] !== "z") {
    const tzHour = Number(match[10]);
    const tzMin = Number(match[11]);
    if (tzHour > 23 || tzMin > 59) return false;
  }
  return !Number.isNaN(new Date(raw).getTime());
}

export const PublishedAtSchema = v.pipe(
  v.string(),
  v.trim(),
  v.check(isValidIsoTimestamp, "Invalid ISO 8601 publish timestamp"),
  v.transform((val): string | null => (val ? new Date(val).toISOString() : null)),
);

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
  publishedAt: v.optional(v.nullable(PublishedAtSchema)),
  password: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(128)))),
  passwordHint: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(200)))),
  tagSlugs: v.optional(v.array(v.string()), []),
  categoryId: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1)))),
  pluginMeta: v.optional(PluginMetaSchema),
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

export const ENTRY_BATCH_ACTIONS = [
  "publish",
  "unpublish",
  "pin",
  "unpin",
  "enableRawHtml",
  "disableRawHtml",
  "delete",
] as const;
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
