import type { EntryStatus, EntryType } from "@openrin/blog-core/contracts";
import { slugify as baseSlugify } from "@openrin/server/utils";
import { parseFrontmatter } from "./archive-yaml.ts";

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
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
}

function unwrapCdata(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("<![CDATA[") && trimmed.endsWith("]]>")) {
    return trimmed.slice(9, -3).trim();
  }
  return decodeXmlEntities(trimmed);
}

export function extractXmlTag(block: string, tagName: string): string {
  const escaped = tagName.replace(/:/g, "\\:");
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
  const match = block.match(re);
  return match?.[1] ? unwrapCdata(match[1]) : "";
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
