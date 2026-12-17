import type {
  EntryStatus,
  EntryType,
  I18nSettings,
  ImportMarkdownInput,
  ImportResultDTO,
  ImportWordPressInput,
  SupportedLocale,
} from "@openrin/contracts";
import { DEFAULT_I18N_SETTINGS, prepareCacheEpochBumpStatement, SETTING_KEYS } from "@openrin/core";
import {
  chunkArray,
  findOne,
  insertRow,
  prepInsert,
  type RinDatabase,
  type TableRow,
} from "@openrin/db";
import { extractPlainText } from "@openrin/markdown/edge";
import type { ServerEnv } from "../env.ts";
import { prepareSyncEntryFtsStatements } from "../fts.ts";
import { enqueueTask, enqueueTaskBatch, requireTaskQueue } from "../task-queue.ts";
import { safeJsonParse } from "../utils.ts";
import { prepareSyncTagsStatements } from "./entry-writer.ts";
import {
  extractWxrTags,
  extractXmlTag,
  parseMarkdownFrontmatter,
  slugify,
  toIsoDate,
} from "./importer-parsers.ts";

const CHUNK_SIZE = 50;
const DEFAULT_FEATURES_JSON = JSON.stringify({
  hasCode: false,
  hasMath: false,
  hasMermaid: false,
  hasImages: false,
});

export interface PreparedImportEntry {
  label: string;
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
}

export async function insertImportedEntry(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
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

  requireTaskQueue(params.env);
  const nowIso = new Date().toISOString();
  const plainText = extractPlainText(params.rawHtml || params.contentMd);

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

  await params.db.batch([
    prepInsert(params.db, "entry_translations", {
      entry_id: entryRow.id,
      locale: params.locale,
      title: params.title,
      summary: params.summary || plainText.slice(0, 160),
      ai_summary: null,
      content_md: params.contentMd,
      rendered_html: params.rawHtml ?? "",
      toc_json: "[]",
      features_json: DEFAULT_FEATURES_JSON,
      render_version: 0,
      render_mode: "edge-fallback",
      plain_text: "",
      updated_at: nowIso,
    }),
    ...prepareSyncTagsStatements(params.db, entryRow.id, params.tags, { replace: false, nowIso }),
    ...prepareSyncEntryFtsStatements(
      params.d1,
      entryRow.id,
      params.status,
      [
        {
          locale: params.locale,
          title: params.title,
          summary: params.summary,
          plainText,
        },
      ],
      { skipDelete: true },
    ),
  ]);

  await enqueueTask(params.env, {
    type: "entries:compile-translation",
    data: {
      entryId: entryRow.id,
      locale: params.locale,
      ...(params.rawHtml ? { useStoredHtml: true } : {}),
    },
  });

  return "imported";
}

async function batchInsertPreparedEntries(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
  authorId: number;
  items: PreparedImportEntry[];
  stats: ImportResultDTO;
  existingSlugs: Set<string>;
}): Promise<void> {
  const { db, d1, env, authorId, items, stats, existingSlugs } = params;
  const toInsert: PreparedImportEntry[] = [];

  for (const item of items) {
    if (existingSlugs.has(item.slug)) {
      stats.skipped += 1;
      continue;
    }
    existingSlugs.add(item.slug);
    toInsert.push(item);
  }

  if (toInsert.length === 0) return;

  requireTaskQueue(env);
  const nowIso = new Date().toISOString();
  const compileTasks: Array<{ type: string; data: Record<string, unknown> }> = [];

  for (let start = 0; start < toInsert.length; start += CHUNK_SIZE) {
    const chunkItems = toInsert.slice(start, start + CHUNK_SIZE);
    const isLastChunk = start + CHUNK_SIZE >= toInsert.length;

    const entryResults = await db.batch(
      chunkItems.map((item) =>
        prepInsert(
          db,
          "entries",
          {
            slug: item.slug,
            type: item.type,
            status: item.status,
            author_id: authorId,
            cover_image: item.coverImage,
            pinned: 0,
            listed: 1,
            published_at:
              item.status === "published" ? (item.publishedAt ?? nowIso) : item.publishedAt,
            created_at: item.publishedAt ?? nowIso,
            updated_at: nowIso,
          },
          { returning: true },
        ),
      ),
    );

    const childStmts: D1PreparedStatement[] = [];
    for (let j = 0; j < chunkItems.length; j += 1) {
      const item = chunkItems[j]!;
      const inserted = entryResults[j]?.results?.[0] as TableRow<"entries"> | undefined;
      if (!inserted) continue;
      const plainText = extractPlainText(item.rawHtml || item.contentMd);

      childStmts.push(
        prepInsert(db, "entry_translations", {
          entry_id: inserted.id,
          locale: item.locale,
          title: item.title,
          summary: item.summary || plainText.slice(0, 160),
          ai_summary: null,
          content_md: item.contentMd,
          rendered_html: item.rawHtml ?? "",
          toc_json: "[]",
          features_json: DEFAULT_FEATURES_JSON,
          render_version: 0,
          render_mode: "edge-fallback",
          plain_text: "",
          updated_at: nowIso,
        }),
        ...prepareSyncTagsStatements(db, inserted.id, item.tags, { replace: false, nowIso }),
        ...prepareSyncEntryFtsStatements(
          d1,
          inserted.id,
          item.status,
          [
            {
              locale: item.locale,
              title: item.title,
              summary: item.summary,
              plainText,
            },
          ],
          { skipDelete: true },
        ),
      );
      compileTasks.push({
        type: "entries:compile-translation",
        data: {
          entryId: inserted.id,
          locale: item.locale,
          ...(item.rawHtml ? { useStoredHtml: true } : {}),
        },
      });
      stats.importedEntries += 1;
    }

    if (isLastChunk && stats.importedEntries > 0) {
      childStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
    }
    if (childStmts.length > 0) {
      await db.batch(childStmts);
    }
  }

  await enqueueTaskBatch(env, compileTasks);
}

export async function importMarkdownItems(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
  authorId: number;
  input: ImportMarkdownInput;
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
  });

  return stats;
}

export async function importWordPressXml(params: {
  db: RinDatabase;
  d1: D1Database;
  env: ServerEnv["Bindings"];
  authorId: number;
  input: ImportWordPressInput;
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
        contentMd: extractPlainText(contentHtml),
        rawHtml: contentHtml,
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
  });

  return stats;
}
