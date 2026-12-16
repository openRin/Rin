import type {
  EntryStatus,
  EntryType,
  ImportMarkdownInput,
  ImportResultDTO,
  ImportWordPressInput,
  SupportedLocale,
} from "@openrin/contracts";
import { bumpCacheEpoch, fetchSiteContextFast } from "@openrin/core";
import { findOne, insertRow, type RinDatabase } from "@openrin/db";
import { extractPlainText, renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import { syncEntryFts } from "../fts.ts";
import {
  extractWxrTags,
  extractXmlTag,
  parseMarkdownFrontmatter,
  slugify,
  toIsoDate,
} from "../routes/importer-parsers.ts";
import { compileRawHtmlFallback, syncTagsForEntry } from "./entry-writer.ts";

export async function insertImportedEntry(params: {
  db: RinDatabase;
  d1: D1Database;
  authorId: number;
  locale: SupportedLocale;
  slug: string;
  title: string;
  summary: string;
  contentMd: string;
  rawHtml?: string;
  type: EntryType;
  status: EntryStatus;
  publishedAt: string | null;
  coverImage: string | null;
  tags: string[];
}): Promise<"imported" | "skipped"> {
  const existing = await findOne(params.db, "entries", { slug: params.slug });
  if (existing) {
    return "skipped";
  }

  const nowIso = new Date().toISOString();
  const compiled = params.rawHtml
    ? compileRawHtmlFallback(params.contentMd, params.rawHtml)
    : renderMarkdownEdgeFallback(params.contentMd);

  const entryRow = await insertRow(params.db, "entries", {
    slug: params.slug,
    type: params.type,
    status: params.status,
    author_id: params.authorId,
    cover_image: params.coverImage,
    pinned: 0,
    listed: 1,
    published_at:
      params.status === "published" ? (params.publishedAt ?? nowIso) : params.publishedAt,
    created_at: params.publishedAt ?? nowIso,
    updated_at: nowIso,
  });

  await insertRow(params.db, "entry_translations", {
    entry_id: entryRow.id,
    locale: params.locale,
    title: params.title,
    summary: params.summary || compiled.plainText.slice(0, 160),
    ai_summary: null,
    content_md: params.contentMd,
    rendered_html: compiled.renderedHtml,
    toc_json: JSON.stringify(compiled.toc),
    features_json: JSON.stringify(compiled.features),
    render_version: compiled.renderVersion,
    render_mode: compiled.renderMode,
    plain_text: compiled.plainText,
    updated_at: nowIso,
  });

  await syncTagsForEntry(params.db, entryRow.id, params.tags, { replace: false });
  await syncEntryFts(params.d1, entryRow.id, params.status, [
    {
      locale: params.locale,
      title: params.title,
      summary: params.summary,
      plainText: compiled.plainText,
    },
  ]);

  return "imported";
}

export async function importMarkdownItems(params: {
  db: RinDatabase;
  d1: D1Database;
  authorId: number;
  input: ImportMarkdownInput;
}): Promise<ImportResultDTO> {
  const site = await fetchSiteContextFast(params.db);
  const stats: ImportResultDTO = {
    importedEntries: 0,
    importedMoments: 0,
    importedFriends: 0,
    importedComments: 0,
    skipped: 0,
    errors: [],
  };

  for (let i = 0; i < params.input.items.length; i += 1) {
    const item = params.input.items[i]!;
    try {
      const parsed = parseMarkdownFrontmatter(item.content);
      const fallbackBase = item.filename
        ? item.filename.replace(/\.[^.]+$/, "")
        : `markdown-${i + 1}`;
      const title = parsed.title || fallbackBase;
      const entrySlug = slugify(parsed.slug || fallbackBase);
      const outcome = await insertImportedEntry({
        db: params.db,
        d1: params.d1,
        authorId: params.authorId,
        locale: item.locale ?? site.i18n.defaultLocale,
        slug: entrySlug,
        title,
        summary: parsed.summary ?? "",
        contentMd: parsed.body,
        type: parsed.type ?? item.type ?? "post",
        status: parsed.status ?? "published",
        publishedAt: parsed.date ? toIsoDate(parsed.date) : null,
        coverImage: parsed.coverImage ?? null,
        tags: parsed.tags,
      });
      if (outcome === "imported") stats.importedEntries += 1;
      else stats.skipped += 1;
    } catch (err) {
      stats.errors.push(
        `${item.filename ?? `item #${i + 1}`}: ${err instanceof Error ? err.message : "import error"}`,
      );
    }
  }

  if (stats.importedEntries > 0) {
    await bumpCacheEpoch(params.db);
  }
  return stats;
}

export async function importWordPressXml(params: {
  db: RinDatabase;
  d1: D1Database;
  authorId: number;
  input: ImportWordPressInput;
}): Promise<ImportResultDTO> {
  const site = await fetchSiteContextFast(params.db);
  const locale = params.input.locale ?? site.i18n.defaultLocale;

  const stats: ImportResultDTO = {
    importedEntries: 0,
    importedMoments: 0,
    importedFriends: 0,
    importedComments: 0,
    skipped: 0,
    errors: [],
  };

  const itemBlocks = [...params.input.xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map(
    (m) => m[1] ?? "",
  );
  for (let i = 0; i < itemBlocks.length; i += 1) {
    const block = itemBlocks[i]!;
    try {
      const postType = extractXmlTag(block, "wp:post_type") || "post";
      if (postType !== "post" && postType !== "page") {
        stats.skipped += 1;
        continue;
      }

      const title = extractXmlTag(block, "title") || `wp-post-${i + 1}`;
      const postName = extractXmlTag(block, "wp:post_name") || title;
      const contentHtml = extractXmlTag(block, "content:encoded");
      const excerpt = extractXmlTag(block, "excerpt:encoded");
      const wpStatus = extractXmlTag(block, "wp:status");
      const postDate =
        extractXmlTag(block, "wp:post_date_gmt") || extractXmlTag(block, "wp:post_date");
      const status: EntryStatus =
        wpStatus === "publish" ? "published" : wpStatus === "draft" ? "draft" : "archived";

      const outcome = await insertImportedEntry({
        db: params.db,
        d1: params.d1,
        authorId: params.authorId,
        locale,
        slug: slugify(postName, "wp"),
        title,
        summary: excerpt,
        contentMd: extractPlainText(contentHtml),
        rawHtml: contentHtml,
        type: postType === "page" ? "page" : "post",
        status,
        publishedAt: toIsoDate(postDate),
        coverImage: null,
        tags: extractWxrTags(block),
      });
      if (outcome === "imported") stats.importedEntries += 1;
      else stats.skipped += 1;
    } catch (err) {
      stats.errors.push(
        `wp item #${i + 1}: ${err instanceof Error ? err.message : "import error"}`,
      );
    }
  }

  if (stats.importedEntries > 0) {
    await bumpCacheEpoch(params.db);
  }
  return stats;
}
