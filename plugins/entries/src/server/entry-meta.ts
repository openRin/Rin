import type { ExistingTargetContent } from "@openrin/blog-admin";
import {
  buildEntryPath,
  type EntryType,
  type PostPermalinkFormat,
} from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { extractImagesFromMarkdown } from "@openrin/markdown/text";

export interface EditableTranslation {
  locale: SupportedLocale;
  title: string;
  summary: string;
  aiSummary: string;
  contentMd: string;
}

export function getStatusBadgeTone(status: string): "success" | "warning" | "muted" {
  switch (status) {
    case "published":
      return "success";
    case "draft":
      return "warning";
    default:
      return "muted";
  }
}

export function getStatusLabelKey(status: string) {
  switch (status) {
    case "published":
      return "adminEntries.statusPublished" as const;
    case "archived":
      return "adminEntries.statusArchived" as const;
    default:
      return "adminEntries.statusDraft" as const;
  }
}

export function getVisibilityBadgeTone(
  status: string,
  listed: boolean,
): "default" | "warning" | "muted" {
  if (status !== "published") return "muted";
  return listed ? "default" : "warning";
}

export function getVisibilityLabelKey(status: string, listed: boolean) {
  if (status !== "published") return "adminEntries.visibilityPrivate" as const;
  return listed
    ? ("adminEntries.visibilityPublic" as const)
    : ("adminEntries.visibilityUnlisted" as const);
}

export function extractFirstCoverImage(
  translations: ReadonlyArray<{ contentMd: string }>,
): string | null {
  for (const tr of translations) {
    for (const url of extractImagesFromMarkdown(tr.contentMd)) {
      if (!url.startsWith("//")) return url;
    }
  }
  return null;
}

export function extractAllArticleImages(
  translations: readonly EditableTranslation[],
  activeLocale: SupportedLocale,
): string[] {
  const seen = new Set<string>();
  const all: string[] = [];
  const active = translations.find((tr) => tr.locale === activeLocale);
  const ordered = active ? [active, ...translations.filter((tr) => tr !== active)] : translations;
  for (const tr of ordered) {
    for (const url of extractImagesFromMarkdown(tr.contentMd)) {
      if (!seen.has(url)) {
        seen.add(url);
        all.push(url);
      }
    }
  }
  return all;
}

export function buildExistingTranslateTargets(
  translations: readonly EditableTranslation[],
): Partial<Record<SupportedLocale, ExistingTargetContent>> {
  const map: Partial<Record<SupportedLocale, ExistingTargetContent>> = {};
  for (const tr of translations) {
    map[tr.locale] = {
      title: tr.title,
      summary: tr.summary,
      aiSummary: tr.aiSummary,
      contentMd: tr.contentMd,
    };
  }
  return map;
}

export function buildPublicEntryHref(params: {
  entryId: number | null;
  status: string;
  slug: string;
  type: EntryType;
  publishedAt?: string | null;
  updatedAt?: string | null;
  permalinkFormat?: PostPermalinkFormat;
  activeLocale: SupportedLocale;
  defaultLocale: SupportedLocale;
}): string | null {
  const cleanSlug = params.slug.trim();
  if (!params.entryId || params.status !== "published" || !cleanSlug) {
    return null;
  }
  const basePath = buildEntryPath(
    {
      id: params.entryId,
      slug: cleanSlug,
      type: params.type,
      publishedAt: params.publishedAt,
      updatedAt: params.updatedAt,
    },
    params.permalinkFormat,
  );
  return buildLocalizedPath(basePath, params.activeLocale, params.defaultLocale);
}
