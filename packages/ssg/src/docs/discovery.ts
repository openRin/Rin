import { join } from "node:path";
import { loadMarkdownDirectory } from "../content.ts";
import { normalizeRoutePath, routeToHref } from "../paths.ts";
import type { MarkdownDocument } from "../types.ts";
import { buildSearchIndex } from "./search.ts";
import type {
  DocsLocaleConfig,
  DocsSiteConfig,
  DocsVersionConfig,
  LoadedLocaleBundle,
  ResolvedDocPage,
  ResolvedSidebarGroup,
  ResolvedSidebarItem,
  SwitchOption,
} from "./types.ts";

export function computeRoutePrefix(
  version: DocsVersionConfig,
  locale: DocsLocaleConfig,
  defaultVersion: string,
  defaultLocale: string,
): string {
  const parts: string[] = [];
  if (version.id !== defaultVersion) parts.push(version.id);
  if (locale.id !== defaultLocale) parts.push(locale.id);
  return parts.length === 0 ? "/" : `/${parts.join("/")}`;
}

function sortDocs(docs: MarkdownDocument[]): MarkdownDocument[] {
  return [...docs].sort((a, b) => {
    const ao = a.order ?? Number.MAX_SAFE_INTEGER;
    const bo = b.order ?? Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    return a.slug.localeCompare(b.slug);
  });
}

function buildSidebar(
  docs: MarkdownDocument[],
  locale: DocsLocaleConfig,
  base: string,
): ResolvedSidebarGroup[] {
  const bySlug = new Map(docs.map((d) => [d.slug, d]));
  const usedSlugs = new Set<string>();
  const groups: ResolvedSidebarGroup[] = [];

  for (const group of locale.sidebar ?? []) {
    const items: ResolvedSidebarItem[] = [];
    for (const item of group.items) {
      const doc = bySlug.get(item.slug);
      if (!doc) continue;
      usedSlugs.add(doc.slug);
      items.push({
        text: item.text || doc.title,
        slug: doc.slug,
        href: routeToHref(base, doc.routePath, true),
        routePath: doc.routePath,
      });
    }
    if (items.length > 0) {
      groups.push({ text: group.text, items });
    }
  }

  const remaining = sortDocs(docs.filter((d) => !usedSlugs.has(d.slug) && d.slug !== ""));
  if (remaining.length > 0) {
    const autoItems: ResolvedSidebarItem[] = remaining.map((doc) => ({
      text: doc.title,
      slug: doc.slug,
      href: routeToHref(base, doc.routePath, true),
      routePath: doc.routePath,
    }));
    groups.push({
      text: locale.id === "zh" ? "文档" : "Docs",
      items: autoItems,
    });
  }

  return groups;
}

export async function loadAllLocaleBundles(
  config: DocsSiteConfig,
  base: string,
): Promise<LoadedLocaleBundle[]> {
  const bundles: LoadedLocaleBundle[] = [];

  for (const version of config.versions) {
    for (const locale of version.locales) {
      const routePrefix = computeRoutePrefix(
        version,
        locale,
        config.defaultVersion,
        config.defaultLocale,
      );
      const contentDir = join(version.rootDir, locale.dir);
      const docs = await loadMarkdownDirectory(contentDir, {
        routePrefix,
        base,
        cleanUrls: true,
        markdown: config.markdown,
      });

      const sidebar = buildSidebar(docs, locale, base);
      const flatOrder = sidebar.flatMap((g) => g.items);
      const orderIdx = new Map(flatOrder.map((item, idx) => [item.slug, idx]));

      const pages: ResolvedDocPage[] = docs.map((doc) => {
        const idx = orderIdx.get(doc.slug);
        const prev = idx !== undefined && idx > 0 ? flatOrder[idx - 1] : undefined;
        const next =
          idx !== undefined && idx < flatOrder.length - 1 ? flatOrder[idx + 1] : undefined;
        return {
          version: version.id,
          locale: locale.id,
          slug: doc.slug,
          routePath: doc.routePath,
          href: routeToHref(base, doc.routePath, true),
          doc,
          prev,
          next,
        };
      });

      const homeRoute = normalizeRoutePath(routePrefix);
      const search = buildSearchIndex(pages, version.id, locale.id, base);

      bundles.push({
        version,
        locale,
        routePrefix,
        homeRoute,
        homeHref: routeToHref(base, homeRoute, true),
        pages,
        sidebar,
        searchAssetPath: search.path,
        searchAssetHref: search.href,
        searchJson: search.json,
      });
    }
  }

  return bundles;
}

export function resolveVersionOptions(
  bundles: LoadedLocaleBundle[],
  current: LoadedLocaleBundle,
  currentSlug: string,
  base: string,
): SwitchOption[] {
  const seen = new Set<string>();
  const options: SwitchOption[] = [];

  for (const bundle of bundles) {
    if (seen.has(bundle.version.id)) continue;
    const sameLocaleBundle =
      bundles.find(
        (b) => b.version.id === bundle.version.id && b.locale.id === current.locale.id,
      ) ?? bundle;

    seen.add(bundle.version.id);
    const matchingPage = sameLocaleBundle.pages.find((p) => p.slug === currentSlug);
    const fallbackPage = sameLocaleBundle.sidebar[0]?.items[0];
    const targetHref = matchingPage
      ? matchingPage.href
      : sameLocaleBundle.version.landing
        ? sameLocaleBundle.homeHref
        : (fallbackPage?.href ?? routeToHref(base, sameLocaleBundle.homeRoute, true));

    options.push({
      id: bundle.version.id,
      label: bundle.version.label,
      href: targetHref,
      active: bundle.version.id === current.version.id,
    });
  }

  return options;
}

export function resolveLocaleOptions(
  bundles: LoadedLocaleBundle[],
  current: LoadedLocaleBundle,
  currentSlug: string,
): SwitchOption[] {
  const sameVersionBundles = bundles.filter((b) => b.version.id === current.version.id);
  return sameVersionBundles.map((bundle) => {
    const matchingPage = bundle.pages.find((p) => p.slug === currentSlug);
    const fallbackPage = bundle.sidebar[0]?.items[0];
    const targetHref = matchingPage
      ? matchingPage.href
      : bundle.version.landing
        ? bundle.homeHref
        : (fallbackPage?.href ?? bundle.homeHref);
    return {
      id: bundle.locale.id,
      label: bundle.locale.label,
      href: targetHref,
      active: bundle.locale.id === current.locale.id,
    };
  });
}
