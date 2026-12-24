import type { PublicSiteConfig } from "@openrin/contracts/lite";
import { BLOG_SETTING_KEYS } from "./contracts/blog-settings.ts";

export const POST_PERMALINK_FORMATS = [
  "/post/:slug",
  "/posts/:slug",
  "/post/:year/:month/:slug",
  "/:year/:month/:slug",
  "/post/:id",
] as const;

export type PostPermalinkFormat = (typeof POST_PERMALINK_FORMATS)[number];

export const DEFAULT_POST_PERMALINK_FORMAT: PostPermalinkFormat = "/post/:slug";

const RESERVED_ROOT_SEGMENTS = new Set([
  "admin",
  "api",
  "blob",
  "page",
  "post",
  "posts",
  "archive",
  "tags",
  "categories",
  "moments",
  "friends",
  "search",
  "rss.xml",
  "atom.xml",
  "feed.json",
  "sitemap.xml",
  "sitemap.xsl",
  "robots.txt",
]);

const VALID_YEAR_RE = /^(?:19[7-9]\d|2\d{3})$/;
const VALID_MONTH_RE = /^(?:0[1-9]|1[0-2])$/;

export function isReservedPageSlug(slug: string): boolean {
  const clean = slug.trim().toLowerCase();
  return Boolean(clean) && RESERVED_ROOT_SEGMENTS.has(clean);
}

export function normalizePostPermalinkFormat(raw: unknown): PostPermalinkFormat {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if ((POST_PERMALINK_FORMATS as readonly string[]).includes(trimmed)) {
      return trimmed as PostPermalinkFormat;
    }
  }
  return DEFAULT_POST_PERMALINK_FORMAT;
}

export function getPostPermalinkFormatFromSite(
  site: Pick<PublicSiteConfig, "publicSettings"> | undefined,
): PostPermalinkFormat {
  const cfg = site?.publicSettings?.[BLOG_SETTING_KEYS.ENTRIES_CONFIG] as
    | { postPermalinkFormat?: unknown }
    | undefined;
  return normalizePostPermalinkFormat(cfg?.postPermalinkFormat);
}

export function normalizeAutoCoverFromContent(raw: unknown): boolean {
  return raw === true;
}

export function getAutoCoverFromContentFromSite(
  site: Pick<PublicSiteConfig, "publicSettings"> | undefined,
): boolean {
  const cfg = site?.publicSettings?.[BLOG_SETTING_KEYS.ENTRIES_CONFIG] as
    | { autoCoverFromContent?: unknown }
    | undefined;
  return normalizeAutoCoverFromContent(cfg?.autoCoverFromContent);
}

function extractYearMonth(
  publishedAt?: string | null,
  updatedAt?: string | null,
): {
  year: string;
  month: string;
} {
  const raw = (publishedAt || updatedAt || "").trim();
  const match = raw.match(/^(\d{4})-(\d{2})/);
  if (match && VALID_YEAR_RE.test(match[1]!) && VALID_MONTH_RE.test(match[2]!)) {
    return { year: match[1]!, month: match[2]! };
  }
  if (raw) {
    const date = new Date(raw);
    if (!Number.isNaN(date.getTime())) {
      const y = String(date.getUTCFullYear());
      const m = String(date.getUTCMonth() + 1).padStart(2, "0");
      if (VALID_YEAR_RE.test(y) && VALID_MONTH_RE.test(m)) {
        return { year: y, month: m };
      }
    }
  }
  return { year: "1970", month: "01" };
}

export interface EntryPermalinkInput {
  id?: number | null;
  slug: string;
  type?: string | null;
  publishedAt?: string | null;
  updatedAt?: string | null;
}

export function buildEntryPath(
  entry: EntryPermalinkInput,
  format: PostPermalinkFormat = DEFAULT_POST_PERMALINK_FORMAT,
): string {
  const slug = entry.slug.trim();
  if (!slug) return "/";
  if (entry.type === "page") {
    return `/${slug}`;
  }
  const normalized = normalizePostPermalinkFormat(format);
  if (normalized === "/post/:id") {
    const id = Number(entry.id);
    if (Number.isSafeInteger(id) && id > 0) {
      return `/post/${id}`;
    }
    return `/post/${slug}`;
  }
  if (normalized === "/posts/:slug") {
    return `/posts/${slug}`;
  }
  if (normalized === "/post/:year/:month/:slug") {
    const { year, month } = extractYearMonth(entry.publishedAt, entry.updatedAt);
    return `/post/${year}/${month}/${slug}`;
  }
  if (normalized === "/:year/:month/:slug") {
    const { year, month } = extractYearMonth(entry.publishedAt, entry.updatedAt);
    return `/${year}/${month}/${slug}`;
  }
  return `/post/${slug}`;
}

export interface MatchedEntryPermalink {
  type: "post" | "page";
  lookup: string;
  decodedPath: string;
}

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    if (!decoded || decoded.includes("/")) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function matchEntryPermalinkPath(path: string): MatchedEntryPermalink | null {
  const parts = path.split("/");
  if (parts[0] !== "") return null;
  const segs = parts.slice(1);
  if (segs.length === 0 || segs.some((s) => s.length === 0)) return null;

  if (
    segs.length === 4 &&
    segs[0] === "post" &&
    VALID_YEAR_RE.test(segs[1]!) &&
    VALID_MONTH_RE.test(segs[2]!)
  ) {
    const slug = safeDecodeSegment(segs[3]!);
    if (!slug) return null;
    return { type: "post", lookup: slug, decodedPath: `/post/${segs[1]}/${segs[2]}/${slug}` };
  }

  if (segs.length === 3 && VALID_YEAR_RE.test(segs[0]!) && VALID_MONTH_RE.test(segs[1]!)) {
    const slug = safeDecodeSegment(segs[2]!);
    if (!slug) return null;
    return { type: "post", lookup: slug, decodedPath: `/${segs[0]}/${segs[1]}/${slug}` };
  }

  if (segs.length === 2 && (segs[0] === "post" || segs[0] === "posts")) {
    const slug = safeDecodeSegment(segs[1]!);
    if (!slug) return null;
    return { type: "post", lookup: slug, decodedPath: `/${segs[0]}/${slug}` };
  }

  if (segs.length === 1) {
    const slug = safeDecodeSegment(segs[0]!);
    if (!slug || RESERVED_ROOT_SEGMENTS.has(slug.toLowerCase())) return null;
    return { type: "page", lookup: slug, decodedPath: `/${slug}` };
  }

  return null;
}
