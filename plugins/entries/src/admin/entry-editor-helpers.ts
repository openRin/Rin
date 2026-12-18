import type { TranslateApplyPayload } from "@openrin/blog-admin";
import type {
  EntryStatus,
  EntryType,
  UpsertEntryInput,
  UpsertTranslationInput,
} from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts";
import type { EditableTranslation } from "../server/entry-meta.ts";

export function buildUpsertEntryPayload(params: {
  slug: string;
  type: EntryType;
  status: EntryStatus;
  pinned: boolean;
  listed: boolean;
  coverImage: string;
  tagsText: string;
  categoryId?: number | null;
  translations: readonly EditableTranslation[];
}): UpsertEntryInput {
  const compiledTranslations: UpsertTranslationInput[] = params.translations.map((tr) => ({
    locale: tr.locale,
    title: tr.title || params.slug,
    summary: tr.summary,
    aiSummary: tr.aiSummary.trim() || null,
    contentMd: tr.contentMd,
  }));

  return {
    slug: params.slug.trim(),
    type: params.type,
    status: params.status,
    pinned: params.pinned,
    listed: params.listed,
    coverImage: params.coverImage.trim() || null,
    tagSlugs: params.tagsText
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean),
    ...(params.categoryId !== undefined ? { categoryId: params.categoryId } : {}),
    translations: compiledTranslations,
  };
}

export function applyTranslatedFields(
  translations: EditableTranslation[],
  payload: TranslateApplyPayload,
  ensureLocale: (loc: SupportedLocale, activate?: boolean) => void,
): void {
  ensureLocale(payload.locale, false);
  const dest = translations.find((tr) => tr.locale === payload.locale);
  if (!dest) return;
  if (payload.title !== undefined) dest.title = payload.title;
  if (payload.summary !== undefined) dest.summary = payload.summary;
  if (payload.aiSummary !== undefined) dest.aiSummary = payload.aiSummary;
  dest.contentMd = payload.contentMd;
}
