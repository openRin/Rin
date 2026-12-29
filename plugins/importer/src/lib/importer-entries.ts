import type { WriteProvenanceLike } from "@openrin/blog-core";
import type {
  EntryStatus,
  EntryType,
  ImportMarkdownInput,
  ImportResultDTO,
  ImportWordPressInput,
} from "@openrin/blog-core/contracts";
import type { I18nSettings, SupportedLocale } from "@openrin/contracts";
import { DEFAULT_I18N_SETTINGS, SETTING_KEYS } from "@openrin/core";
import { chunkArray, type RinDatabase } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { safeJsonParse } from "@openrin/server/utils";
import {
  batchInsertPreparedEntries,
  insertImportedEntry,
  type PreparedImportEntry,
} from "./importer-entries-batch.ts";
import {
  extractWxrTags,
  extractXmlTag,
  parseMarkdownFrontmatter,
  slugify,
  toIsoDate,
} from "./importer-parsers.ts";
import { wordPressHtmlToMarkdown } from "./wordpress-html.ts";

export { insertImportedEntry, type PreparedImportEntry };

export async function importMarkdownItems(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
  authorId: number;
  input: ImportMarkdownInput;
  onPublicChange?: () => void;
  writeProvenance?: WriteProvenanceLike;
}): Promise<ImportResultDTO> {
  const stats: ImportResultDTO = {
    importedEntries: 0,
    importedMoments: 0,
    importedFriends: 0,
    importedComments: 0,
    skipped: 0,
    errors: [],
  };

  const parsedItems: Array<{
    rawLocale?: SupportedLocale;
    slug: string;
    title: string;
    summary: string;
    contentMd: string;
    type: EntryType;
    status: EntryStatus;
    publishedAt: string | null;
    coverImage: string | null;
    tags: string[];
    label: string;
  }> = [];

  for (let i = 0; i < params.input.items.length; i += 1) {
    const item = params.input.items[i]!;
    try {
      const parsed = parseMarkdownFrontmatter(item.content);
      const fallbackBase = item.filename
        ? item.filename.replace(/\.[^.]+$/, "")
        : `markdown-${i + 1}`;
      const title = parsed.title || fallbackBase;
      const entrySlug = slugify(parsed.slug || fallbackBase);
      parsedItems.push({
        rawLocale: item.locale,
        slug: entrySlug,
        title,
        summary: parsed.summary ?? "",
        contentMd: parsed.body,
        type: parsed.type ?? item.type ?? "post",
        status: parsed.status ?? "published",
        publishedAt: parsed.date ? toIsoDate(parsed.date) : null,
        coverImage: parsed.coverImage ?? null,
        tags: parsed.tags,
        label: item.filename ?? `item #${i + 1}`,
      });
    } catch (err) {
      stats.errors.push(
        `${item.filename ?? `item #${i + 1}`}: ${err instanceof Error ? err.message : "import error"}`,
      );
    }
  }

  if (parsedItems.length === 0) return stats;

  const needDefaultLocale = parsedItems.some((it) => !it.rawLocale);
  const slugs = [...new Set(parsedItems.map((it) => it.slug))];
  const preStmts: D1PreparedStatement[] = [];
  if (needDefaultLocale) {
    preStmts.push(
      params.db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.I18N_CONFIG),
    );
  }
  for (const chunk of chunkArray(slugs, 80)) {
    preStmts.push(
      params.db
        .prepare(`SELECT slug FROM entries WHERE slug IN (${chunk.map(() => "?").join(", ")})`)
        .bind(...chunk),
    );
  }

  const preResults = await params.db.batch(preStmts);
  let resIdx = 0;
  let defaultLocale = DEFAULT_I18N_SETTINGS.defaultLocale;
  if (needDefaultLocale) {
    const rawI18n = (preResults[0]?.results?.[0] as { value_json?: string } | undefined)
      ?.value_json;
    defaultLocale = safeJsonParse<I18nSettings>(rawI18n, DEFAULT_I18N_SETTINGS).defaultLocale;
    resIdx = 1;
  }

  const existingSlugs = new Set<string>();
  for (let i = resIdx; i < preResults.length; i += 1) {
    for (const row of (preResults[i]?.results ?? []) as Array<{ slug: string }>) {
      existingSlugs.add(row.slug);
    }
  }

  await batchInsertPreparedEntries({
    db: params.db,
    d1: params.d1,
    env: params.env,
    authorId: params.authorId,
    items: parsedItems.map((it) => ({
      ...it,
      locale: it.rawLocale ?? defaultLocale,
    })),
    stats,
    existingSlugs,
    onPublicChange: params.onPublicChange,
    writeProvenance: params.writeProvenance,
  });

  return stats;
}

export async function importWordPressXml(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
  authorId: number;
  input: ImportWordPressInput;
  onPublicChange?: () => void;
  writeProvenance?: WriteProvenanceLike;
}): Promise<ImportResultDTO> {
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
  const parsedItems: Omit<PreparedImportEntry, "locale">[] = [];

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
      if (wpStatus === "trash" || wpStatus === "auto-draft") {
        stats.skipped += 1;
        continue;
      }
      const postDate =
        extractXmlTag(block, "wp:post_date_gmt") || extractXmlTag(block, "wp:post_date");
      const status: EntryStatus =
        wpStatus === "publish" ? "published" : wpStatus === "draft" ? "draft" : "archived";

      const rawSlug = slugify(postName, "wp");
      const uniqueSlug = parsedItems.some((it) => it.slug === rawSlug)
        ? `${rawSlug}-${i + 1}`
        : rawSlug;

      parsedItems.push({
        label: `wp item #${i + 1}`,
        slug: uniqueSlug,
        title,
        summary: excerpt,
        contentMd: wordPressHtmlToMarkdown(contentHtml),
        type: postType === "page" ? "page" : "post",
        status,
        publishedAt: toIsoDate(postDate),
        coverImage: null,
        tags: extractWxrTags(block),
      });
    } catch (err) {
      stats.errors.push(
        `wp item #${i + 1}: ${err instanceof Error ? err.message : "import error"}`,
      );
    }
  }

  if (parsedItems.length === 0) return stats;

  const needDefaultLocale = !params.input.locale;
  const slugs = [...new Set(parsedItems.map((it) => it.slug))];
  const preStmts: D1PreparedStatement[] = [];
  if (needDefaultLocale) {
    preStmts.push(
      params.db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.I18N_CONFIG),
    );
  }
  for (const chunk of chunkArray(slugs, 80)) {
    preStmts.push(
      params.db
        .prepare(`SELECT slug FROM entries WHERE slug IN (${chunk.map(() => "?").join(", ")})`)
        .bind(...chunk),
    );
  }

  const preResults = await params.db.batch(preStmts);
  let resIdx = 0;
  let resolvedLocale = params.input.locale ?? DEFAULT_I18N_SETTINGS.defaultLocale;
  if (needDefaultLocale) {
    const rawI18n = (preResults[0]?.results?.[0] as { value_json?: string } | undefined)
      ?.value_json;
    resolvedLocale = safeJsonParse<I18nSettings>(rawI18n, DEFAULT_I18N_SETTINGS).defaultLocale;
    resIdx = 1;
  }

  const existingSlugs = new Set<string>();
  for (let i = resIdx; i < preResults.length; i += 1) {
    for (const row of (preResults[i]?.results ?? []) as Array<{ slug: string }>) {
      existingSlugs.add(row.slug);
    }
  }

  await batchInsertPreparedEntries({
    db: params.db,
    d1: params.d1,
    env: params.env,
    authorId: params.authorId,
    items: parsedItems.map((it) => ({ ...it, locale: resolvedLocale })),
    stats,
    existingSlugs,
    onPublicChange: params.onPublicChange,
  });

  return stats;
}
