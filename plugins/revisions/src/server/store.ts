import type { EntryBeforeUpdateHookPayload } from "@openrin/blog-core/events";
import type { RevisionDetailDTO, RevisionListItemDTO } from "./types.ts";

export const MAX_REVISIONS_PER_LOCALE = 20;

export function prepareInsertRevisionStatement(
  db: D1Database,
  input: {
    entryId: number;
    locale: string;
    title: string;
    summary: string;
    contentMd: string;
    authorId: number | null;
    reason: "save" | "before-restore";
    createdAt: string;
  },
): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO entry_revisions (entry_id, locale, title, summary, content_md, author_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      input.entryId,
      input.locale,
      input.title,
      input.summary,
      input.contentMd,
      input.authorId,
      input.reason,
      input.createdAt,
    );
}

export function preparePruneRevisionsStatement(
  db: D1Database,
  entryId: number,
  locale: string,
  limit = MAX_REVISIONS_PER_LOCALE,
): D1PreparedStatement {
  return db
    .prepare(
      `DELETE FROM entry_revisions
       WHERE entry_id = ? AND locale = ?
         AND id NOT IN (
           SELECT id FROM entry_revisions
           WHERE entry_id = ? AND locale = ?
           ORDER BY created_at DESC, id DESC
           LIMIT ?
         )`,
    )
    .bind(entryId, locale, entryId, locale, limit);
}

export async function recordRevisionsOnEntryUpdate(
  payload: EntryBeforeUpdateHookPayload,
): Promise<number> {
  const db = payload.db as unknown as D1Database | undefined;
  if (!db || payload.previousTranslations.length === 0) return 0;

  const nextByLocale = new Map(payload.nextTranslations.map((tr) => [tr.locale, tr]));
  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  let recorded = 0;

  for (const prev of payload.previousTranslations) {
    const next = nextByLocale.get(prev.locale);
    const changed =
      !next ||
      prev.title !== next.title ||
      prev.summary !== next.summary ||
      prev.contentMd !== next.contentMd;
    if (!changed) continue;

    stmts.push(
      prepareInsertRevisionStatement(db, {
        entryId: payload.entryId,
        locale: prev.locale,
        title: prev.title,
        summary: prev.summary,
        contentMd: prev.contentMd,
        authorId: payload.actorId,
        reason: "save",
        createdAt: nowIso,
      }),
      preparePruneRevisionsStatement(db, payload.entryId, prev.locale),
    );
    recorded += 1;
  }

  if (stmts.length === 0) return 0;
  await db.batch(stmts);
  return recorded;
}

interface RevisionListRow {
  id: number;
  entry_id: number;
  locale: string;
  title: string;
  reason: string;
  author_id: number | null;
  author_name: string | null;
  content_length: number;
  created_at: string;
}

interface RevisionDetailRow {
  id: number;
  entry_id: number;
  locale: string;
  title: string;
  summary: string;
  content_md: string;
  reason: string;
  author_id: number | null;
  author_name: string | null;
  created_at: string;
}

export async function listEntryRevisions(
  db: D1Database,
  entryId: number,
  locale?: string,
): Promise<RevisionListItemDTO[]> {
  const stmt = locale
    ? db
        .prepare(
          `SELECT r.id, r.entry_id, r.locale, r.title, r.reason, r.author_id,
                  u.display_name AS author_name, LENGTH(r.content_md) AS content_length, r.created_at
           FROM entry_revisions r
           LEFT JOIN users u ON r.author_id = u.id
           WHERE r.entry_id = ? AND r.locale = ?
           ORDER BY r.created_at DESC, r.id DESC
           LIMIT 100`,
        )
        .bind(entryId, locale)
    : db
        .prepare(
          `SELECT r.id, r.entry_id, r.locale, r.title, r.reason, r.author_id,
                  u.display_name AS author_name, LENGTH(r.content_md) AS content_length, r.created_at
           FROM entry_revisions r
           LEFT JOIN users u ON r.author_id = u.id
           WHERE r.entry_id = ?
           ORDER BY r.created_at DESC, r.id DESC
           LIMIT 100`,
        )
        .bind(entryId);

  const res = await stmt.all<RevisionListRow>();
  return (res.results ?? []).map((row) => ({
    id: row.id,
    entryId: row.entry_id,
    locale: row.locale,
    title: row.title,
    reason: row.reason,
    authorId: row.author_id ?? null,
    authorName: row.author_name ?? null,
    contentLength: Number(row.content_length ?? 0),
    createdAt: row.created_at,
  }));
}

export async function getEntryRevisionDetail(
  db: D1Database,
  entryId: number,
  revisionId: number,
): Promise<RevisionDetailDTO | null> {
  const row = await db
    .prepare(
      `SELECT r.id, r.entry_id, r.locale, r.title, r.summary, r.content_md, r.reason,
              r.author_id, u.display_name AS author_name, r.created_at
       FROM entry_revisions r
       LEFT JOIN users u ON r.author_id = u.id
       WHERE r.id = ? AND r.entry_id = ?
       LIMIT 1`,
    )
    .bind(revisionId, entryId)
    .first<RevisionDetailRow>();

  if (!row) return null;
  return {
    id: row.id,
    entryId: row.entry_id,
    locale: row.locale,
    title: row.title,
    summary: row.summary,
    contentMd: row.content_md,
    reason: row.reason,
    authorId: row.author_id ?? null,
    authorName: row.author_name ?? null,
    createdAt: row.created_at,
  };
}
