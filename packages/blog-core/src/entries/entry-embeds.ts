import type { SupportedLocale } from "@openrin/contracts";
import { isMissingTableError } from "@openrin/core";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import { extractProseEmbeds } from "@openrin/markdown/edge";
import {
  buildEntryPath,
  DEFAULT_POST_PERMALINK_FORMAT,
  type PostPermalinkFormat,
} from "../permalink.ts";

export interface EmbeddedEntryRef {
  readonly entryId: number;
  readonly slug: string;
  readonly title: string;
  readonly path: string;
}

export interface FindEntriesByEmbedOptions {
  readonly locale?: string;
  readonly defaultLocale?: string;
  readonly permalinkFormat?: PostPermalinkFormat;
}

const MAX_KEY_CHUNK = 60;

function isMissingEmbedOrEntryTable(err: unknown): boolean {
  if (!isMissingTableError(err)) return false;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("no such table: entry_embeds") ||
    msg.includes("no such table: entries") ||
    msg.includes("no such table: entry_translations")
  );
}

export async function syncEntryEmbeds(
  db: D1Database,
  entryId: number,
  markdownTexts: readonly string[],
): Promise<void> {
  if (!Number.isSafeInteger(entryId) || entryId <= 0) return;

  const unique = new Map<string, { type: string; key: string }>();
  for (const text of markdownTexts) {
    if (!text?.includes("[[")) continue;
    for (const ref of extractProseEmbeds(text)) {
      unique.set(`${ref.type}\0${ref.key}`, ref);
    }
  }

  const stmts: D1PreparedStatement[] = [
    db.prepare("DELETE FROM entry_embeds WHERE entry_id = ?").bind(entryId),
  ];
  for (const ref of unique.values()) {
    stmts.push(
      db
        .prepare("INSERT INTO entry_embeds (entry_id, embed_type, embed_key) VALUES (?, ?, ?)")
        .bind(entryId, ref.type, ref.key),
    );
  }

  try {
    await db.batch(stmts);
  } catch (err) {
    if (isMissingEmbedOrEntryTable(err)) return;
    throw err;
  }
}

export async function deleteEntryEmbeds(db: D1Database, entryId: number): Promise<void> {
  if (!Number.isSafeInteger(entryId) || entryId <= 0) return;
  try {
    await db.prepare("DELETE FROM entry_embeds WHERE entry_id = ?").bind(entryId).run();
  } catch (err) {
    if (isMissingEmbedOrEntryTable(err)) return;
    throw err;
  }
}

interface EmbedEntryRow {
  embed_key: string;
  entry_id: number;
  slug: string;
  type: "post" | "page";
  published_at: string | null;
  updated_at: string;
  title: string | null;
}

export async function findPublishedEntriesByEmbed(
  db: D1Database,
  embedType: string,
  embedKeys: readonly string[],
  options: FindEntriesByEmbedOptions = {},
): Promise<Map<string, EmbeddedEntryRef[]>> {
  const result = new Map<string, EmbeddedEntryRef[]>();
  const normalizedType = embedType.trim().toLowerCase();
  const uniqueKeys = [...new Set(embedKeys.map((k) => k.trim()).filter(Boolean))];
  if (!normalizedType || uniqueKeys.length === 0) return result;

  const locale = (options.locale ?? options.defaultLocale ?? "zh-CN") as SupportedLocale;
  const defaultLocale = (options.defaultLocale ?? locale) as SupportedLocale;
  const permalinkFormat = options.permalinkFormat ?? DEFAULT_POST_PERMALINK_FORMAT;

  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < uniqueKeys.length; i += MAX_KEY_CHUNK) {
    const chunk = uniqueKeys.slice(i, i + MAX_KEY_CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    stmts.push(
      db
        .prepare(
          `SELECT ee.embed_key, e.id AS entry_id, e.slug, e.type, e.published_at, e.updated_at,
                  (SELECT t.title FROM entry_translations t
                   WHERE t.entry_id = e.id
                   ORDER BY CASE WHEN t.locale = ? THEN 0 WHEN t.locale = ? THEN 1 ELSE 2 END,
                            t.sort_order ASC, t.id ASC
                   LIMIT 1) AS title
           FROM entry_embeds ee
           INNER JOIN entries e ON e.id = ee.entry_id
           WHERE ee.embed_type = ?
             AND ee.embed_key IN (${placeholders})
             AND e.status = 'published'
             AND (e.published_at IS NULL OR e.published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
           ORDER BY COALESCE(e.published_at, e.updated_at) DESC, e.id DESC`,
        )
        .bind(locale, defaultLocale, normalizedType, ...chunk),
    );
  }

  let batchResults: D1Result<unknown>[];
  try {
    batchResults = await db.batch(stmts);
  } catch (err) {
    if (isMissingEmbedOrEntryTable(err)) return result;
    throw err;
  }

  const seen = new Set<string>();
  for (const res of batchResults) {
    for (const row of (res.results ?? []) as EmbedEntryRow[]) {
      const dedupeKey = `${row.embed_key}\0${row.entry_id}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const canonicalPath = buildEntryPath(
        {
          id: row.entry_id,
          slug: row.slug,
          type: row.type,
          publishedAt: row.published_at,
          updatedAt: row.updated_at,
        },
        permalinkFormat,
      );
      const path = buildLocalizedPath(canonicalPath, locale, defaultLocale);
      const list = result.get(row.embed_key) ?? [];
      list.push({
        entryId: row.entry_id,
        slug: row.slug,
        title: row.title?.trim() || row.slug,
        path,
      });
      result.set(row.embed_key, list);
    }
  }

  return result;
}
