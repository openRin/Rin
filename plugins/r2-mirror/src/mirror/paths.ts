import { buildEntryPath, type PostPermalinkFormat } from "@openrin/blog-core/contracts";
import { buildLocalizedPath } from "@openrin/i18n/routing";

const EXACT_FILE_RE =
  /^(?:robots\.txt|sitemap\.xml|sitemap\.xsl|rss\.xml|atom\.xml|feed\.json|[a-z]{2}(?:-[a-z]{2})?\/(?:rss\.xml|atom\.xml|feed\.json))$/i;

export const FEED_OR_META_PATH_RE =
  /^\/(?:robots\.txt|sitemap\.xml|sitemap\.xsl|rss\.xml|atom\.xml|feed\.json|[a-z]{2}(?:-[a-z]{2})?\/(?:rss\.xml|atom\.xml|feed\.json))$/i;

export function publicPathToR2Key(pathname: string): string {
  const trimmed = pathname.replace(/^\/+/, "");
  if (!trimmed) return "index.html";
  if (trimmed.endsWith("/")) return `${trimmed}index.html`;
  if (EXACT_FILE_RE.test(trimmed)) return trimmed;
  return `${trimmed}/index.html`;
}

export function r2KeyToPublicUrl(origin: string, key: string): string {
  const base = origin.replace(/\/+$/, "");
  if (key === "index.html") return `${base}/`;
  if (key.endsWith("/index.html")) return `${base}/${key.slice(0, -"/index.html".length)}`;
  return `${base}/${key}`;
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
  const urls = new Set<string>();
  for (const key of keys) {
    for (const url of r2KeyToPurgeUrls(origin, key)) {
      urls.add(url);
    }
  }
  return [...urls];
}

export const MOMENTS_PAGE_SIZE = 20;

export function buildTagPaths(
  locales: readonly string[],
  defaultLocale: string,
  slug: string,
  totalPosts: number,
  pageSize: number,
): string[] {
  const paths = new Set<string>();
  const totalPages = Math.max(1, Math.ceil(Math.max(0, totalPosts) / Math.max(1, pageSize)));
  for (const loc of locales) {
    const lp = (p: string) => buildLocalizedPath(p, loc as never, defaultLocale as never);
    paths.add(lp(`/tags/${slug}`));
    for (let p = 2; p <= totalPages; p += 1) {
      paths.add(lp(`/tags/${slug}/page/${p}`));
    }
  }
  return [...paths];
}

export function buildMomentsPaths(
  locales: readonly string[],
  defaultLocale: string,
  totalMoments: number,
  pageSize = MOMENTS_PAGE_SIZE,
): string[] {
  const paths = new Set<string>();
  const totalPages = Math.max(1, Math.ceil(Math.max(0, totalMoments) / Math.max(1, pageSize)));
  for (const loc of locales) {
    const lp = (p: string) => buildLocalizedPath(p, loc as never, defaultLocale as never);
    paths.add(lp("/moments"));
    for (let p = 2; p <= totalPages; p += 1) {
      paths.add(lp(`/moments/page/${p}`));
    }
  }
  return [...paths];
}

export function buildCorePaths(
  locales: readonly string[],
  defaultLocale: string,
  totalListedPosts: number,
  pageSize: number,
  modules: Record<string, boolean>,
): string[] {
  const paths = new Set<string>(["/sitemap.xml", "/sitemap.xsl", "/robots.txt"]);
  const totalPages = Math.max(1, Math.ceil(totalListedPosts / Math.max(1, pageSize)));
  for (const loc of locales) {
    const lp = (p: string) => buildLocalizedPath(p, loc as never, defaultLocale as never);
    paths.add(lp("/"));
    for (let p = 2; p <= totalPages; p += 1) paths.add(lp(`/page/${p}`));
    paths.add(lp("/archive"));
    paths.add(lp("/tags"));
    if (modules.categories) paths.add(lp("/categories"));
    if (modules.moments) paths.add(lp("/moments"));
    if (modules.friends) paths.add(lp("/friends"));
    if (modules.search) paths.add(lp("/search"));
    paths.add(lp("/rss.xml"));
    paths.add(lp("/atom.xml"));
    paths.add(lp("/feed.json"));
  }
  return [...paths];
}

export function entryToLocalizedPaths(
  entry: {
    id?: number | null;
    slug: string;
    type: "post" | "page";
    published_at?: string | null;
    updated_at?: string | null;
  },
  locales: readonly string[],
  defaultLocale: string,
  permalinkFormat?: PostPermalinkFormat,
): string[] {
  const base = buildEntryPath(
    {
      id: entry.id,
      slug: entry.slug,
      type: entry.type,
      publishedAt: entry.published_at,
      updatedAt: entry.updated_at,
    },
    permalinkFormat,
  );
  return locales.map((loc) => buildLocalizedPath(base, loc as never, defaultLocale as never));
}
