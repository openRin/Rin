import { buildEntryPath, type PostPermalinkFormat } from "@openrin/blog-core/contracts";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { MirrorMutationHint } from "./types.ts";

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

function readPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function parsePositiveIdList(raw: string): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const id = Number(trimmed);
    if (Number.isSafeInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

const PLUGIN_SCOPE_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
const EMBED_TYPE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const EMBED_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/;

const COLON_RESOURCE_SCOPE_RE = /^([a-z][a-z0-9-]*):(.*)$/;

function parseEmbedClause(raw: string): { embedType: string; embedKey?: string } | null {
  const body = raw.startsWith("embed:") ? raw.slice(6) : raw;
  const sepIdx = body.indexOf(":");
  if (sepIdx === -1) {
    return EMBED_TYPE_RE.test(body) ? { embedType: body } : null;
  }
  const embedType = body.slice(0, sepIdx);
  const embedKey = body.slice(sepIdx + 1);
  if (!EMBED_TYPE_RE.test(embedType) || !EMBED_KEY_RE.test(embedKey)) return null;
  return { embedType, embedKey };
}

export function isNoOpMirrorHint(hint: MirrorMutationHint): boolean {
  if (hint.scope === "none") return true;
  if (hint.scope === "comment" || hint.scope === "entry") {
    return (
      readPositiveInt(hint.entryId) === undefined &&
      !hint.entryIds?.some((id) => readPositiveInt(id) !== undefined)
    );
  }
  if (hint.scope === "plugin") {
    return !hint.pluginId?.trim();
  }
  if (hint.scope === "embed") {
    return !hint.embedType?.trim();
  }
  return false;
}

export function parseCacheScopeHeader(raw: string | null): MirrorMutationHint | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed === "none" || trimmed === "full" || trimmed === "moments" || trimmed === "friends") {
    return { scope: trimmed };
  }
  if (trimmed.startsWith("plugin:")) {
    const [pluginPart, embedPart] = trimmed.slice(7).split("|", 2);
    const pluginId = pluginPart ?? "";
    if (!PLUGIN_SCOPE_ID_RE.test(pluginId)) return null;
    if (embedPart?.startsWith("embed:")) {
      const embed = parseEmbedClause(embedPart);
      if (embed) return { scope: "plugin", pluginId, ...embed };
    }
    return { scope: "plugin", pluginId };
  }
  if (trimmed.startsWith("embed:")) {
    const embed = parseEmbedClause(trimmed);
    return embed ? { scope: "embed", ...embed } : null;
  }
  const resourceMatch = COLON_RESOURCE_SCOPE_RE.exec(trimmed);
  if (resourceMatch) {
    const kind = resourceMatch[1]!;
    const ids = parsePositiveIdList(resourceMatch[2]!);
    if (kind === "entry" || kind === "comment") {
      if (ids.length === 1) return { scope: kind, entryId: ids[0] };
      if (ids.length > 1) return { scope: kind, entryIds: ids };
      return { scope: "none" };
    }
    // Empty or non-ID resource scopes (e.g. "media:", "tag:") must never fall back to a full rebuild.
    if (ids.length === 0) {
      return { scope: "none" };
    }
  }
  return null;
}

const FULL_REBUILD_PREFIXES = [
  "/api/v1/admin/theme",
  "/api/v1/admin/settings",
  "/api/v1/admin/modules",
  "/api/v1/admin/categories",
  "/api/v1/admin/import",
  "/api/v1/auth/profile",
] as const;

function matchesPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function classifyMirrorMutation(
  pathname: string,
  _method: string,
  body: Record<string, unknown> | null,
): MirrorMutationHint {
  if (
    pathname.startsWith("/api/v1/admin/media") ||
    pathname.startsWith("/api/v1/tokens") ||
    pathname.startsWith("/api/v1/admin/plugins") ||
    pathname.startsWith("/api/v1/admin/ai") ||
    pathname.startsWith("/api/v1/analytics") ||
    pathname.startsWith("/api/v1/admin/analytics") ||
    pathname === "/api/v1/admin/mirror/sync" ||
    pathname.startsWith("/api/v1/admin/migrations") ||
    pathname.startsWith("/api/v1/admin/notifications") ||
    pathname.startsWith("/api/v1/admin/db-migrator") ||
    pathname === "/api/v1/admin/entries/translate-batch" ||
    pathname === "/api/v1/admin/entries/translate-batch/cancel" ||
    /^\/api\/v1\/admin\/entries\/\d+\/ai-summary$/.test(pathname)
  ) {
    return { scope: "none" };
  }
  if (pathname === "/api/v1/admin/entries/batch") {
    return { scope: "full" };
  }
  const entryMatch = pathname.match(/^\/api\/v1\/admin\/entries(?:\/(\d+))?/);
  if (entryMatch) {
    return {
      scope: "entry",
      entryId: readPositiveInt(body?.id) ?? (entryMatch[1] ? Number(entryMatch[1]) : undefined),
    };
  }
  if (pathname.startsWith("/api/v1/comments") || pathname.startsWith("/api/v1/admin/comments")) {
    const nested = body?.comment as Record<string, unknown> | undefined;
    return {
      scope: "comment",
      entryId: readPositiveInt(body?.entryId) ?? readPositiveInt(nested?.entryId),
    };
  }
  if (
    pathname.startsWith("/api/v1/moments") ||
    pathname.startsWith("/api/v1/admin/moments") ||
    matchesPathPrefix(pathname, "/api/v1/admin/resources/moments")
  ) {
    return { scope: "moments" };
  }
  if (
    pathname.startsWith("/api/v1/friends") ||
    pathname.startsWith("/api/v1/admin/friends") ||
    matchesPathPrefix(pathname, "/api/v1/admin/resources/friends")
  ) {
    return { scope: "friends" };
  }
  if (FULL_REBUILD_PREFIXES.some((prefix) => matchesPathPrefix(pathname, prefix))) {
    return { scope: "full" };
  }
  return { scope: "none" };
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
