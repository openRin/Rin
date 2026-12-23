import { buildEntryPath, getPostPermalinkFormatFromSite } from "@openrin/blog-core/contracts";
import type { PublicSiteConfig } from "@openrin/contracts";
import type { PublishedEntryRow } from "./types.ts";

export const MOMENTS_PAGE_SIZE = 20;
export const FEED_OR_META_PATH_RE =
  /^\/(?:robots\.txt|sitemap\.xml|sitemap\.xsl|rss\.xml|atom\.xml|feed\.json|[a-z]{2}(?:-[a-z]{2})?\/(?:rss\.xml|atom\.xml|feed\.json))$/i;

export function normalizeMirrorPath(raw: string): string {
  const path = raw.trim();
  if (!path) return "";
  return `/${path.replace(/^\/+|\/+$/g, "")}`;
}

export function publicPathToR2Key(path: string): string {
  const key = normalizeMirrorPath(path).slice(1);
  if (!key) return "index.html";
  return FEED_OR_META_PATH_RE.test(`/${key}`) ? key : `${key}/index.html`;
}

export function r2KeyToPublicPath(key: string): string {
  return key === "index.html" ? "/" : `/${key.replace(/\/index\.html$/, "")}`;
}

export function r2KeyToPublicUrl(origin: string, key: string): string {
  const base = origin.replace(/\/+$/, "");
  const path = r2KeyToPublicPath(key);
  return `${base}${path}`;
}

export function r2KeyToPurgeUrls(origin: string, key: string): string[] {
  const base = origin.replace(/\/+$/, "");
  if (key === "index.html") return [`${base}/`, `${base}/index.html`];
  if (key.endsWith("/index.html")) {
    const clean = key.slice(0, -"/index.html".length);
    return [`${base}/${clean}`, `${base}/${clean}/`, `${base}/${key}`];
  }
  return [`${base}/${key}`];
}

export function collectPurgeUrls(origin: string, keys: readonly string[]): string[] {
  return [...new Set(keys.flatMap((key) => r2KeyToPurgeUrls(origin, key)))];
}

export function filterKeyGroups(
  groups: Record<string, string[]> | undefined,
  keep: (key: string) => boolean,
) {
  if (!groups) return;
  const retained: Record<string, string[]> = {};
  for (const [id, keys] of Object.entries(groups)) {
    const live = keys.filter(keep);
    if (live.length) retained[id] = live;
  }
  return Object.keys(retained).length ? retained : undefined;
}

export function localizedPaths(locales: readonly string[], defaultLocale: string, paths: string[]) {
  return locales.flatMap((locale) => {
    if (locale === defaultLocale) return paths;
    const prefix = `/${locale.toLowerCase()}`;
    return paths.map((path) => (path === "/" ? prefix : prefix + path));
  });
}

export function paginated(base: string, count: number, pageSize: number): string[] {
  const paths = [base || "/"];
  const pages = Math.ceil(count / Math.max(1, pageSize));
  for (let page = 2; page <= pages; page++) paths.push(`${base}/page/${page}`);
  return paths;
}

export function buildTagPaths(
  locales: readonly string[],
  defaultLocale: string,
  slug: string,
  count: number,
  pageSize: number,
) {
  return localizedPaths(locales, defaultLocale, paginated(`/tags/${slug}`, count, pageSize));
}

export function buildMomentsPaths(
  locales: readonly string[],
  defaultLocale: string,
  count: number,
  pageSize = MOMENTS_PAGE_SIZE,
) {
  return localizedPaths(locales, defaultLocale, paginated("/moments", count, pageSize));
}

export function buildCorePaths(
  locales: readonly string[],
  defaultLocale: string,
  postCount: number,
  pageSize: number,
  modules: PublicSiteConfig["modules"],
) {
  const paths = [...paginated("", postCount, pageSize), "/archive"];
  if (modules.tags !== false) paths.push("/tags");
  for (const name of ["categories", "friends", "search"] as const) {
    if (modules[name]) paths.push(`/${name}`);
  }
  paths.push("/rss.xml", "/atom.xml", "/feed.json");
  return [
    ...localizedPaths(locales, defaultLocale, paths),
    "/sitemap.xml",
    "/sitemap.xsl",
    "/robots.txt",
  ];
}

export function entryToLocalizedPaths(entry: PublishedEntryRow, site: PublicSiteConfig) {
  const { enabledLocales, defaultLocale } = site.i18n;
  const path = buildEntryPath(
    {
      id: entry.id,
      type: entry.type,
      slug: entry.slug,
      publishedAt: entry.published_at,
      updatedAt: entry.updated_at,
    },
    getPostPermalinkFormatFromSite(site),
  );
  return localizedPaths(enabledLocales, defaultLocale, [path]);
}
