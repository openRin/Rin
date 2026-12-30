import type { EntryStatus, EntryType } from "@openrin/blog-core/contracts";
import { slugify as baseSlugify } from "@openrin/server/utils";
import type { RinArchiveComment } from "./archive.ts";
import { parseFrontmatter } from "./archive-yaml.ts";
import { wordPressCommentToPlainText } from "./wordpress-html.ts";

export interface ParsedMarkdownFrontmatter {
  title?: string;
  slug?: string;
  summary?: string;
  date?: string;
  status?: EntryStatus;
  type?: EntryType;
  coverImage?: string;
  tags: string[];
  body: string;
}

export function slugify(raw: string, fallbackPrefix = "imported"): string {
  return baseSlugify(raw, fallbackPrefix, { timestampFallback: true });
}

export function parseMarkdownFrontmatter(raw: string): ParsedMarkdownFrontmatter {
  const { data, body } = parseFrontmatter(raw);
  const result: ParsedMarkdownFrontmatter = { tags: [], body };
  const asStr = (val: unknown) =>
    val === null || val === undefined || val === "" ? undefined : String(val).trim();

  for (const [rawKey, rawVal] of Object.entries(data)) {
    const key = rawKey.toLowerCase();
    if (key === "tags") {
      const items = Array.isArray(rawVal)
        ? rawVal
        : typeof rawVal === "string" && rawVal
          ? rawVal.split(",")
          : [];
      for (const item of items) {
        const s = asStr(item);
        if (s) result.tags.push(s);
      }
      continue;
    }
    const val = asStr(rawVal);
    if (!val) continue;
    if (key === "title") result.title = val;
    else if (key === "slug") result.slug = val;
    else if (key === "summary" || key === "description" || key === "excerpt") result.summary = val;
    else if (key === "date" || key === "published" || key === "publishedat") result.date = val;
    else if (key === "cover" || key === "coverimage" || key === "avatar") result.coverImage = val;
    else if (key === "status" && (val === "draft" || val === "published" || val === "archived")) {
      result.status = val;
    } else if (key === "type" && (val === "post" || val === "page")) {
      result.type = val;
    }
  }
  return result;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (full, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : full;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (full, hex: string) => {
      const n = Number.parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : full;
    });
}

function unwrapCdata(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("<![CDATA[") && trimmed.endsWith("]]>")) {
    return trimmed
      .slice(9, -3)
      .replace(/\]\]><!\[CDATA\[/g, "")
      .trim();
  }
  return decodeXmlEntities(trimmed);
}

export function extractXmlTag(block: string, tagName: string): string {
  const escaped = tagName.replace(/:/g, "\\:");
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
  const match = block.match(re);
  return match?.[1] ? unwrapCdata(match[1]) : "";
}

export function stripWxrCommentBlocks(itemBlock: string): string {
  return itemBlock.replace(/<wp:comment\b[^>]*>[\s\S]*?<\/wp:comment>/gi, "");
}

function parseOptionalPositiveInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return undefined;
  const n = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function mapWxrCommentStatus(rawApproved: string): RinArchiveComment["status"] | null {
  const normalized = rawApproved.trim().toLowerCase();
  if (normalized === "" || normalized === "1" || normalized === "approve") return "approved";
  if (normalized === "0" || normalized === "hold") return "pending";
  if (normalized === "spam") return "spam";
  if (normalized === "trash" || normalized === "post-trashed") return null;
  return "pending";
}

export function extractWxrComments(
  itemBlock: string,
  entrySlug: string,
): { comments: RinArchiveComment[]; skipped: number } {
  // Ignore any <wp:comment> text that appears inside post/excerpt content bodies.
  const withoutBodies = itemBlock
    .replace(/<content:encoded\b[^>]*>[\s\S]*?<\/content:encoded>/gi, "")
    .replace(/<excerpt:encoded\b[^>]*>[\s\S]*?<\/excerpt:encoded>/gi, "");

  const comments: RinArchiveComment[] = [];
  let skipped = 0;

  for (const match of withoutBodies.matchAll(/<wp:comment\b[^>]*>([\s\S]*?)<\/wp:comment>/gi)) {
    const commentBlock = match[1] ?? "";
    const commentType = extractXmlTag(commentBlock, "wp:comment_type").trim().toLowerCase();
    if (commentType && commentType !== "comment") {
      skipped += 1;
      continue;
    }

    const status = mapWxrCommentStatus(extractXmlTag(commentBlock, "wp:comment_approved"));
    if (status === null) {
      skipped += 1;
      continue;
    }

    const content = wordPressCommentToPlainText(extractXmlTag(commentBlock, "wp:comment_content"));
    if (!content) {
      skipped += 1;
      continue;
    }

    const id = parseOptionalPositiveInt(extractXmlTag(commentBlock, "wp:comment_id"));
    const parentId =
      parseOptionalPositiveInt(extractXmlTag(commentBlock, "wp:comment_parent")) ?? null;
    const rawDateGmt = extractXmlTag(commentBlock, "wp:comment_date_gmt");
    const rawDateLocal = extractXmlTag(commentBlock, "wp:comment_date");
    const createdAt = toIsoDate(rawDateGmt) ?? toIsoDate(rawDateLocal);

    comments.push({
      ...(id !== undefined ? { id } : {}),
      feedId: 0,
      entrySlug,
      parentId,
      authorUsername: null,
      content,
      guestName: extractXmlTag(commentBlock, "wp:comment_author").trim(),
      guestEmail: extractXmlTag(commentBlock, "wp:comment_author_email").trim(),
      guestWebsite: extractXmlTag(commentBlock, "wp:comment_author_url").trim(),
      status,
      createdAt,
    });
  }

  return { comments, skipped };
}

export function extractWxrTags(block: string): string[] {
  const results = new Set<string>();
  const re = /<category[^>]*domain=["'](?:post_tag|category)["'][^>]*>([\s\S]*?)<\/category>/gi;
  let match = re.exec(block);
  while (match) {
    if (match[1]) {
      const name = unwrapCdata(match[1]);
      if (name) results.add(name);
    }
    match = re.exec(block);
  }
  return [...results];
}

export function toIsoDate(raw: string): string | null {
  if (!raw || raw.startsWith("0000-00-00")) return null;
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}
