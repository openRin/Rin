import type { EntryStatus, EntryType } from "@openrin/contracts";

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
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return clean || `${fallbackPrefix}-${Date.now()}`;
}

function unquoteYaml(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseMarkdownFrontmatter(raw: string): ParsedMarkdownFrontmatter {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { tags: [], body: normalized };
  }

  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx < 0) {
    return { tags: [], body: normalized };
  }

  const header = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).trimStart();
  const result: ParsedMarkdownFrontmatter = { tags: [], body };

  let readingTagList = false;
  for (const line of header.split("\n")) {
    if (readingTagList && /^\s*-\s+/.test(line)) {
      result.tags.push(unquoteYaml(line.replace(/^\s*-\s+/, "")));
      continue;
    }
    readingTagList = false;

    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = line.slice(colonIdx + 1).trim();

    if (key === "tags") {
      if (!rawVal) {
        readingTagList = true;
      } else {
        const listBody =
          rawVal.startsWith("[") && rawVal.endsWith("]") ? rawVal.slice(1, -1) : rawVal;
        for (const part of listBody.split(",")) {
          const item = unquoteYaml(part);
          if (item) result.tags.push(item);
        }
      }
      continue;
    }

    const val = unquoteYaml(rawVal);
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

function unwrapCdata(raw: string): string {
  return raw
    .replace(/^<!\[CDATA\[/, "")
    .replace(/\]\]>$/, "")
    .trim();
}

export function extractXmlTag(block: string, tagName: string): string {
  const escaped = tagName.replace(/:/g, "\\:");
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i");
  const match = block.match(re);
  return match?.[1] ? unwrapCdata(match[1]) : "";
}

export function extractWxrTags(block: string): string[] {
  const results: string[] = [];
  const re = /<category[^>]*domain="post_tag"[^>]*>([\s\S]*?)<\/category>/gi;
  let match = re.exec(block);
  while (match) {
    if (match[1]) {
      const name = unwrapCdata(match[1]);
      if (name) results.push(name);
    }
    match = re.exec(block);
  }
  return results;
}

export function toIsoDate(raw: string): string | null {
  if (!raw || raw.startsWith("0000-00-00")) return null;
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}
