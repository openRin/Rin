import type { ExistingTargetContent } from "@openrin/admin-sdk";
import type { EntryType, SupportedLocale } from "@openrin/contracts";
import { buildLocalizedPath } from "@openrin/i18n";
import type { CompiledMarkdownResult } from "@openrin/markdown/browser";
import { extractImagesFromMarkdown } from "@openrin/markdown/edge";

export interface EditableTranslation {
  locale: SupportedLocale;
  title: string;
  summary: string;
  aiSummary: string;
  contentMd: string;
  initialContentMd?: string;
  cachedRenderVersion: number;
  cachedRenderMode?: "browser-full" | "edge-fallback";
  compiled: CompiledMarkdownResult | null;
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

export function extractAllArticleImages(
  translations: readonly EditableTranslation[],
  activeLocale: SupportedLocale,
): string[] {
  const seen = new Set<string>();
  const all: string[] = [];
  const active = translations.find((tr) => tr.locale === activeLocale);
  for (const url of extractImagesFromMarkdown(active?.contentMd ?? "")) {
    if (!seen.has(url)) {
      seen.add(url);
      all.push(url);
    }
  }
  for (const tr of translations) {
    if (tr.locale === activeLocale) continue;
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
  activeLocale: SupportedLocale;
  defaultLocale: SupportedLocale;
}): string | null {
  const cleanSlug = params.slug.trim();
  if (!params.entryId || params.status !== "published" || !cleanSlug) {
    return null;
  }
  const basePath = params.type === "page" ? `/${cleanSlug}` : `/post/${cleanSlug}`;
  return buildLocalizedPath(basePath, params.activeLocale, params.defaultLocale);
}
