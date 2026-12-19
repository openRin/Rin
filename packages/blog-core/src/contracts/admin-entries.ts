import {
  type EntryFeatures,
  EntryFeaturesSchema,
  RENDER_MODES,
  type RenderMode,
  type SupportedLocale,
  type TocItem,
  TocItemSchema,
} from "@openrin/contracts";
import * as v from "@openrin/contracts/validate";
import type { CategorySummaryDTO, EntryStatus, EntryType } from "./entries.ts";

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
  hasPassword: boolean;
  passwordHint?: string | null;
  coverImage: string | null;
  publishedAt: string | null;
  updatedAt: string;
  authorId: number;
  authorName: string;
  translations: AdminEntryTranslationSummary[];
  tagSlugs: string[];
  categoryId?: number | null;
  category?: CategorySummaryDTO | null;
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
  hasPassword: boolean;
  passwordHint?: string | null;
  coverImage: string | null;
  publishedAt: string | null;
  updatedAt: string;
  authorId: number;
  tagSlugs: string[];
  categoryId?: number | null;
  category?: CategorySummaryDTO | null;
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

export type PatchTranslationRenderInput = v.InferInput<typeof PatchTranslationRenderSchema>;
