import { canManageEntry } from "@openrin/blog-core";
import type { RinD1Database, UserDTO } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import type { ServerEnv } from "@openrin/server";
import { requireAuth } from "@openrin/server/auth";
import { resourceCacheScope, setCacheScope } from "@openrin/server/cache-scope";
import { AppError } from "@openrin/server/errors";
import { enqueueTask, requireTaskQueue } from "@openrin/server/task-queue";
import { parseIdParam } from "@openrin/server/utils";
import {
  mapRevisionDetailRow,
  mapRevisionListRows,
  mapRevisionRestoreRow,
  prepareGetEntryRevisionDetailStatement,
  prepareGetEntryRevisionForRestoreStatement,
  prepareInsertRevisionStatement,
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
  author_id: number;
}

function prepareEntryOwnershipStatement(db: D1Database, entryId: number): D1PreparedStatement {
  return db
    .prepare("SELECT id, slug, type, status, author_id FROM entries WHERE id = ? LIMIT 1")
    .bind(entryId);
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
    setCacheScope(c, "none");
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
    setCacheScope(c, "none");
    return c.json(revision);
  });

  app.post("/:id/revisions/:revId/restore", async (c) => {
    const user = c.get("user")!;
    const entryId = parseIdParam(c, "id", "revisions.invalidId");
    const revId = parseIdParam(c, "revId", "revisions.invalidRevisionId");
    const db = c.get("db");

    const [entryRes, restoreRes] = await db.batch([
      prepareEntryOwnershipStatement(db, entryId),
      prepareGetEntryRevisionForRestoreStatement(db, entryId, revId),
    ]);
    const entry = assertManageableEntry(
      (entryRes?.results?.[0] as EntryOwnershipRow | undefined) ?? null,
      user,
    );

    const resolved = mapRevisionRestoreRow(
      (restoreRes?.results?.[0] as RevisionRestoreRow | undefined) ?? null,
    );
    if (!resolved) {
      throw new AppError("NOT_FOUND", 404, "revisions.notFound");
    }
    const { revision, current } = resolved;

    requireTaskQueue(c.env);

    const nowIso = new Date().toISOString();
    const writeStmts: D1PreparedStatement[] = [];

    if (current) {
      writeStmts.push(
        prepareInsertRevisionStatement(db, {
          entryId,
          locale: revision.locale,
          title: current.title,
          summary: current.summary,
          contentMd: current.contentMd,
          authorId: user.id,
          reason: "before-restore",
          createdAt: nowIso,
        }),
        preparePruneRevisionsStatement(db, entryId, revision.locale),
        db
          .prepare(
            "UPDATE entry_translations SET title = ?, summary = ?, content_md = ?, render_version = 0, updated_at = ? WHERE entry_id = ? AND locale = ?",
          )
          .bind(
            revision.title,
            revision.summary,
            revision.contentMd,
            nowIso,
            entryId,
            revision.locale,
          ),
      );
    } else {
      writeStmts.push(
        db
          .prepare(
            `INSERT INTO entry_translations
               (entry_id, locale, title, summary, ai_summary, content_md, rendered_html, toc_json, features_json, render_version, render_mode, plain_text, sort_order, updated_at)
             VALUES (?, ?, ?, ?, NULL, ?, '', '[]', ?, 0, 'edge-fallback', '', 99, ?)`,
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
      );
    }

    const isPublished = entry.status === "published";
    writeStmts.push(
      db.prepare("UPDATE entries SET updated_at = ? WHERE id = ?").bind(nowIso, entryId),
      ...(isPublished ? [prepareCacheEpochBumpStatement(db, nowIso)] : []),
    );

    const batchResults = await db.batch(writeStmts);
    const cacheEpoch = isPublished
      ? parseCacheEpochFromBatchResult(
          batchResults[batchResults.length - 1] as D1Result<{ value_json?: string }>,
        )
      : 0;

    await enqueueTask(c.env, {
      type: COMPILE_TRANSLATION_TASK,
      data: { entryId, locale: revision.locale },
    });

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

    const deferStaticSync = entry.status === "published" && Boolean(c.env.SITE_ORIGIN?.trim());
    setCacheScope(c, entry.status === "published" ? resourceCacheScope("entry", entryId) : "none", {
      deferStaticSync,
    });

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

    setCacheScope(c, "none");
    return c.json({ ok: true, id: revId });
  });

  return app;
}
