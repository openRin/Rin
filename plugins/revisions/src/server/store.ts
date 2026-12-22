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

export function prepareConditionalInsertRevisionStatement(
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
    expectedUpdatedAt: string;
  },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO entry_revisions (entry_id, locale, title, summary, content_md, author_id, reason, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM entry_translations
         WHERE entry_id = ? AND locale = ? AND updated_at = ?
       )`,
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
      input.entryId,
      input.locale,
      input.expectedUpdatedAt,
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
  const nowIso = payload.nowIso ?? new Date().toISOString();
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
  if (payload.statements) {
    payload.statements.push(...stmts);
  } else {
    await db.batch(stmts);
  }
  return recorded;
}

export interface RevisionListRow {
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

export interface RevisionDetailRow {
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

export interface RevisionRestoreRow extends RevisionDetailRow {
  current_translation_id: number | null;
  current_title: string | null;
  current_summary: string | null;
  current_content_md: string | null;
  current_updated_at: string | null;
}

export interface RevisionRestoreLookup {
  revision: RevisionDetailDTO;
  current: {
    title: string;
    summary: string;
    contentMd: string;
    updatedAt: string;
  } | null;
}

export function prepareListEntryRevisionsStatement(
  db: D1Database,
  entryId: number,
  locale?: string,
): D1PreparedStatement {
  return locale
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
}

export function mapRevisionListRows(rows: readonly RevisionListRow[]): RevisionListItemDTO[] {
  return rows.map((row) => ({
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

export async function listEntryRevisions(
  db: D1Database,
  entryId: number,
  locale?: string,
): Promise<RevisionListItemDTO[]> {
  const res = await prepareListEntryRevisionsStatement(db, entryId, locale).all<RevisionListRow>();
  return mapRevisionListRows(res.results ?? []);
}

export function prepareGetEntryRevisionDetailStatement(
  db: D1Database,
  entryId: number,
  revisionId: number,
): D1PreparedStatement {
  return db
    .prepare(
      `SELECT r.id, r.entry_id, r.locale, r.title, r.summary, r.content_md, r.reason,
              r.author_id, u.display_name AS author_name, r.created_at
       FROM entry_revisions r
       LEFT JOIN users u ON r.author_id = u.id
       WHERE r.id = ? AND r.entry_id = ?
       LIMIT 1`,
    )
    .bind(revisionId, entryId);
}

export function mapRevisionDetailRow(
  row: RevisionDetailRow | null | undefined,
): RevisionDetailDTO | null {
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

export async function getEntryRevisionDetail(
  db: D1Database,
  entryId: number,
  revisionId: number,
): Promise<RevisionDetailDTO | null> {
  const row = await prepareGetEntryRevisionDetailStatement(
    db,
    entryId,
    revisionId,
  ).first<RevisionDetailRow>();
  return mapRevisionDetailRow(row);
}

export function prepareGetEntryRevisionForRestoreStatement(
  db: D1Database,
  entryId: number,
  revisionId: number,
): D1PreparedStatement {
  return db
    .prepare(
      `SELECT r.id, r.entry_id, r.locale, r.title, r.summary, r.content_md, r.reason,
              r.author_id, u.display_name AS author_name, r.created_at,
              t.id AS current_translation_id, t.title AS current_title,
              t.summary AS current_summary, t.content_md AS current_content_md,
              t.updated_at AS current_updated_at
       FROM entry_revisions r
       LEFT JOIN users u ON r.author_id = u.id
       LEFT JOIN entry_translations t ON t.entry_id = r.entry_id AND t.locale = r.locale
       WHERE r.id = ? AND r.entry_id = ?
       LIMIT 1`,
    )
    .bind(revisionId, entryId);
}

export function mapRevisionRestoreRow(
  row: RevisionRestoreRow | null | undefined,
): RevisionRestoreLookup | null {
  const revision = mapRevisionDetailRow(row);
  if (!revision || !row) return null;
  return {
    revision,
    current:
      row.current_translation_id !== null
        ? {
            title: row.current_title ?? "",
            summary: row.current_summary ?? "",
            contentMd: row.current_content_md ?? "",
            updatedAt: row.current_updated_at ?? "",
          }
        : null,
  };
}
