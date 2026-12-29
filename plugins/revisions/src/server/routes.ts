import {
  canManageEntry,
  captureEntryWrites,
  isMissingAllowRawHtmlColumnError,
} from "@openrin/blog-core";
import type { RinD1Database, UserDTO } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import {
  isAdmin,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import type { ServerEnv } from "@openrin/server";
import { requireAuth } from "@openrin/server/auth";
import { AppError } from "@openrin/server/errors";
import { enqueueTask, requireTaskQueue } from "@openrin/server/task-queue";
import { parseIdParam } from "@openrin/server/utils";
import {
  mapRevisionDetailRow,
  mapRevisionListRows,
  mapRevisionRestoreRow,
  prepareConditionalInsertRevisionStatement,
  prepareGetEntryRevisionDetailStatement,
  prepareGetEntryRevisionForRestoreStatement,
  prepareListEntryRevisionsStatement,
  preparePruneRevisionsStatement,
  type RevisionDetailRow,
  type RevisionListRow,
  type RevisionRestoreRow,
} from "./store.ts";

const COMPILE_TRANSLATION_TASK = "entries:compile-translation";
const DEFAULT_FEATURES_JSON = JSON.stringify({
  hasCode: false,
  hasMath: false,
  hasMermaid: false,
  hasImages: false,
});

interface EntryOwnershipRow {
  id: number;
  slug: string;
  type: string;
  status: string;
  listed?: number;
  author_id: number;
  allow_raw_html?: number;
}

function prepareEntryOwnershipStatement(
  db: D1Database,
  entryId: number,
  includeAllowRawHtml = false,
): D1PreparedStatement {
  const cols = includeAllowRawHtml
    ? "id, slug, type, status, listed, author_id, allow_raw_html"
    : "id, slug, type, status, listed, author_id";
  return db.prepare(`SELECT ${cols} FROM entries WHERE id = ? LIMIT 1`).bind(entryId);
}

function assertManageableEntry(
  entry: EntryOwnershipRow | null | undefined,
  user: UserDTO,
): EntryOwnershipRow {
  if (!entry) {
    throw new AppError("NOT_FOUND", 404, "entries.notFound");
  }
  if (!canManageEntry(user, entry.author_id)) {
    throw new AppError("FORBIDDEN", 403, "revisions.notOwner");
  }
  return entry;
}

async function requireManageableEntry(
  db: D1Database,
  user: UserDTO,
  entryId: number,
): Promise<EntryOwnershipRow> {
  const entry = await prepareEntryOwnershipStatement(db, entryId).first<EntryOwnershipRow>();
  return assertManageableEntry(entry, user);
}

export function createRevisionRoutes(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.use("*", requireAuth);

  app.get("/:id/revisions", async (c) => {
    const user = c.get("user")!;
    const entryId = parseIdParam(c, "id", "revisions.invalidId");
    const db = c.get("db");
    const locale = c.req.query("locale")?.trim() || undefined;

    const [entryRes, listRes] = await db.batch([
      prepareEntryOwnershipStatement(db, entryId),
      prepareListEntryRevisionsStatement(db, entryId, locale),
    ]);
    assertManageableEntry((entryRes?.results?.[0] as EntryOwnershipRow | undefined) ?? null, user);

    const items = mapRevisionListRows((listRes?.results ?? []) as RevisionListRow[]);
    return c.json({ items });
  });

  app.get("/:id/revisions/:revId", async (c) => {
    const user = c.get("user")!;
    const entryId = parseIdParam(c, "id", "revisions.invalidId");
    const revId = parseIdParam(c, "revId", "revisions.invalidRevisionId");
    const db = c.get("db");

    const [entryRes, detailRes] = await db.batch([
      prepareEntryOwnershipStatement(db, entryId),
      prepareGetEntryRevisionDetailStatement(db, entryId, revId),
    ]);
    assertManageableEntry((entryRes?.results?.[0] as EntryOwnershipRow | undefined) ?? null, user);

    const revision = mapRevisionDetailRow(
      (detailRes?.results?.[0] as RevisionDetailRow | undefined) ?? null,
    );
    if (!revision) {
      throw new AppError("NOT_FOUND", 404, "revisions.notFound");
    }
    return c.json(revision);
  });

  app.post("/:id/revisions/:revId/restore", async (c) => {
    const user = c.get("user")!;
    const entryId = parseIdParam(c, "id", "revisions.invalidId");
    const revId = parseIdParam(c, "revId", "revisions.invalidRevisionId");
    const db = c.get("db");

    const needRawHtmlCheck = !isAdmin(user.role);
    let entryRes: D1Result<unknown> | undefined;
    let restoreRes: D1Result<unknown> | undefined;
    try {
      [entryRes, restoreRes] = await db.batch([
        prepareEntryOwnershipStatement(db, entryId, needRawHtmlCheck),
        prepareGetEntryRevisionForRestoreStatement(db, entryId, revId),
      ]);
    } catch (err) {
      if (!needRawHtmlCheck || !isMissingAllowRawHtmlColumnError(err)) throw err;
      [entryRes, restoreRes] = await db.batch([
        prepareEntryOwnershipStatement(db, entryId, false),
        prepareGetEntryRevisionForRestoreStatement(db, entryId, revId),
      ]);
    }
    const entry = assertManageableEntry(
      (entryRes?.results?.[0] as EntryOwnershipRow | undefined) ?? null,
      user,
    );
    if (needRawHtmlCheck && entry.allow_raw_html) {
      throw new AppError("FORBIDDEN", 403, "revisions.rawHtmlAdminOnly");
    }

    const resolved = mapRevisionRestoreRow(
      (restoreRes?.results?.[0] as RevisionRestoreRow | undefined) ?? null,
    );
    if (!resolved) {
      throw new AppError("NOT_FOUND", 404, "revisions.notFound");
    }
    const { revision, current } = resolved;

    requireTaskQueue(c.env);

    const nowMs = Date.now();
    let nowIso = new Date(nowMs).toISOString();
    if (current && current.updatedAt === nowIso) {
      nowIso = new Date(nowMs + 1).toISOString();
    }

    const isPublished = entry.status === "published";
    const isListed = isPublished && Boolean(entry.listed);
    const finishWrites = captureEntryWrites(c.get("writeProvenance"));
    let cacheEpoch = 0;
    try {
      if (current) {
        const casResults = await db.batch([
          prepareConditionalInsertRevisionStatement(db, {
            entryId,
            locale: revision.locale,
            title: current.title,
            summary: current.summary,
            contentMd: current.contentMd,
            authorId: user.id,
            reason: "before-restore",
            createdAt: nowIso,
            expectedUpdatedAt: current.updatedAt,
          }),
          db
            .prepare(
              "UPDATE entry_translations SET title = ?, summary = ?, content_md = ?, render_version = 0, updated_at = ? WHERE entry_id = ? AND locale = ? AND updated_at = ?",
            )
            .bind(
              revision.title,
              revision.summary,
              revision.contentMd,
              nowIso,
              entryId,
              revision.locale,
              current.updatedAt,
            ),
        ]);
        if ((casResults[1]?.meta?.changes ?? 0) !== 1) {
          throw new AppError("CONFLICT", 409, "revisions.restoreConflict");
        }
      } else {
        const casResults = await db.batch([
          db
            .prepare(
              `INSERT INTO entry_translations
               (entry_id, locale, title, summary, ai_summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, sort_order, updated_at)
             VALUES (?, ?, ?, ?, NULL, ?, '', '[]', ?, 0, 'edge-fallback', '', 99, ?)
             ON CONFLICT(entry_id, locale) DO NOTHING`,
            )
            .bind(
              entryId,
              revision.locale,
              revision.title,
              revision.summary,
              revision.contentMd,
              DEFAULT_FEATURES_JSON,
              nowIso,
            ),
        ]);
        if ((casResults[0]?.meta?.changes ?? 0) !== 1) {
          throw new AppError("CONFLICT", 409, "revisions.restoreConflict");
        }
      }

      const followUpStmts: D1PreparedStatement[] = [
        ...(current ? [preparePruneRevisionsStatement(db, entryId, revision.locale)] : []),
        db.prepare("UPDATE entries SET updated_at = ? WHERE id = ?").bind(nowIso, entryId),
        ...(isPublished ? [prepareCacheEpochBumpStatement(db, nowIso)] : []),
      ];

      const batchResults = await db.batch(followUpStmts);
      cacheEpoch = isPublished
        ? parseCacheEpochFromBatchResult(
            batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }>,
          )
        : 0;
      finishWrites([entryId], isPublished ? [entryId] : [], isListed ? [entryId] : []);
    } catch (err) {
      finishWrites([entryId], [], []);
      throw err;
    }

    try {
      await enqueueTask(c.env, {
        type: COMPILE_TRANSLATION_TASK,
        data: { entryId, locale: revision.locale },
      });
    } catch (err) {
      console.warn("[revisions] Failed to enqueue translation compile after restore:", err);
    }

    const host = c.get("pluginHost");
    if (host) {
      await host.kernel.events.parallel("entry:after-update", {
        db: db as unknown as RinD1Database,
        entryId,
        slug: entry.slug,
        type: entry.type,
        status: entry.status,
      });
    }

    return c.json({
      ok: true,
      entryId,
      revisionId: revision.id,
      locale: revision.locale,
      title: revision.title,
      summary: revision.summary,
      contentMd: revision.contentMd,
      cacheEpoch,
    });
  });

  app.delete("/:id/revisions/:revId", async (c) => {
    const user = c.get("user")!;
    const entryId = parseIdParam(c, "id", "revisions.invalidId");
    const revId = parseIdParam(c, "revId", "revisions.invalidRevisionId");
    const db = c.get("db");
    await requireManageableEntry(db, user, entryId);

    const res = await db
      .prepare("DELETE FROM entry_revisions WHERE id = ? AND entry_id = ?")
      .bind(revId, entryId)
      .run();
    if (!res.meta?.changes) {
      throw new AppError("NOT_FOUND", 404, "revisions.notFound");
    }

    return c.json({ ok: true, id: revId });
  });

  return app;
}
