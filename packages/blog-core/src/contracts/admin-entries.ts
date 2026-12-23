import type { EntryFeatures, RenderMode, SupportedLocale, TocItem } from "@openrin/contracts";
import * as v from "@openrin/contracts/validate";
import type { CategorySummaryDTO, EntryStatus, EntryType, PluginMetaMap } from "./entries.ts";

export const ADMIN_ENTRY_SORTS = ["updated", "created", "published"] as const;
export type AdminEntrySort = (typeof ADMIN_ENTRY_SORTS)[number];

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
  allowRawHtml: boolean;
  hasPassword: boolean;
  passwordHint?: string | null;
  coverImage: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  authorId: number;
  authorName: string;
  translations: AdminEntryTranslationSummary[];
  tagSlugs: string[];
  categoryId?: number | null;
  category?: CategorySummaryDTO | null;
  pluginMeta?: PluginMetaMap;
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
  allowRawHtml: boolean;
  hasPassword: boolean;
  passwordHint?: string | null;
  coverImage: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  authorId: number;
  tagSlugs: string[];
  categoryId?: number | null;
  category?: CategorySummaryDTO | null;
  pluginMeta?: PluginMetaMap;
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
  minCachedVersion: number | null;
}

export const RerenderStaleEntriesSchema = v.object({
  batchSize: v.optional(v.number()),
  targetVersion: v.optional(v.number()),
});

export type RerenderStaleEntriesInput = v.InferInput<typeof RerenderStaleEntriesSchema>;

export interface RerenderStaleEntriesResponse {
  processed: number;
  failed: number;
  remaining: number;
  currentRenderVersion: number;
  cacheEpoch?: number;
}
