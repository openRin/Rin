import { isMissingAllowRawHtmlColumnError } from "@openrin/blog-core";
import type { EntryPlainTextRow } from "@openrin/blog-core/events";
import type { CacheNoticeDTO, RinD1Database } from "@openrin/contracts";
import {
  isMissingTableError,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
} from "@openrin/core";
import { prepUpdate, queryAll, sql } from "@openrin/db";
import {
  type MarkdownPluginHooks,
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
} from "@openrin/markdown/edge";
import type { QueueTaskContext } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { findActiveJobByDedupeKey } from "@openrin/server/task-manager";
import { enqueueTask } from "@openrin/server/task-queue";
import { compileRawHtmlEntry } from "./raw-html-compile.ts";

export const RERENDER_STALE_TASK = "entries:rerender-stale";

export interface RerenderBatchResult {
  processed: number;
  failed: number;
  remaining: number;
  hasPublishedChange: boolean;
  affectedIds: number[];
  publishedIds: number[];
  listedIds: number[];
  cacheEpoch?: number;
  ftsRows: EntryPlainTextRow[];
}

export async function rerenderStaleBatch(
  db: D1Database,
  options: {
    targetVersion: number;
    batchSize: number;
    authorId?: number;
    markdownHooks?: MarkdownPluginHooks;
  },
): Promise<RerenderBatchResult> {
  const isScoped = typeof options.authorId === "number" && Number.isInteger(options.authorId);
  const authorFilter = isScoped ? sql` AND e.author_id = ${options.authorId!}` : sql``;
  const queryRows = (includeAllowRawHtml: boolean) => {
    const rawHtmlCol = includeAllowRawHtml ? sql`, e.allow_raw_html AS allow_raw_html` : sql``;
    return queryAll<{
      translation_id: number;
      entry_id: number;
      locale: string;
      content_md: string;
      entry_status: string;
      entry_listed: number;
      allow_raw_html?: number;
    }>(
      db,
      !isScoped
        ? sql`SELECT t.id AS translation_id, t.entry_id, t.locale, t.content_md, e.status AS entry_status, e.listed AS entry_listed${rawHtmlCol} FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ${options.targetVersion} ORDER BY t.entry_id ASC, t.locale ASC LIMIT ${options.batchSize}`
        : sql`SELECT t.id AS translation_id, e.id AS entry_id, t.locale, t.content_md, e.status AS entry_status, e.listed AS entry_listed${rawHtmlCol} FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ${options.targetVersion}${authorFilter} ORDER BY e.id ASC, t.locale ASC LIMIT ${options.batchSize}`,
    );
  };
  let rows: Awaited<ReturnType<typeof queryRows>>;
  try {
    rows = await queryRows(true);
  } catch (err) {
    if (!isMissingAllowRawHtmlColumnError(err)) throw err;
    rows = await queryRows(false);
  }

  const nowIso = new Date().toISOString();
  const updateStmts: D1PreparedStatement[] = [];
  const ftsRows: EntryPlainTextRow[] = [];
  const affectedIdSet = new Set<number>();
  const publishedIdSet = new Set<number>();
  const listedIdSet = new Set<number>();
  let processed = 0;
  let failed = 0;
  let hasPublishedChange = false;

  for (const row of rows) {
    try {
      const compiled = row.allow_raw_html
        ? compileRawHtmlEntry(row.content_md)
        : await renderMarkdownEdgeFallback(row.content_md, {
            ...options.markdownHooks,
            allowStyleBlocks: true,
          });
      updateStmts.push(
        prepUpdate(
          db,
          "entry_translations",
          {
            rendered_html: compiled.renderedHtml,
            toc_json: JSON.stringify(compiled.toc),
            features_json: JSON.stringify(compiled.features),
            render_version: compiled.renderVersion,
            render_mode: compiled.renderMode,
            plain_text: compiled.plainText,
            updated_at: nowIso,
          },
          { entry_id: row.entry_id, locale: row.locale },
        ),
      );
      affectedIdSet.add(row.entry_id);
      if (row.entry_status === "published") {
        hasPublishedChange = true;
        publishedIdSet.add(row.entry_id);
        if (row.entry_listed) {
          listedIdSet.add(row.entry_id);
        }
        if (compiled.plainText) {
          ftsRows.push({
            translationId: row.translation_id,
            entryId: row.entry_id,
            locale: row.locale,
            plainText: compiled.plainText,
          });
        }
      }
      processed += 1;
    } catch (err) {
      failed += 1;
      console.error(
        `[stale-renders] Failed to rerender entry ${row.entry_id} (${row.locale}):`,
        err,
      );
    }
  }

  const remainingStmt = !isScoped
    ? db
        .prepare("SELECT COUNT(*) AS count FROM entry_translations t WHERE t.render_version < ?")
        .bind(options.targetVersion)
    : db
        .prepare(
          "SELECT COUNT(*) AS count FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ? AND e.author_id = ?",
        )
        .bind(options.targetVersion, options.authorId!);

  let cacheEpoch: number | undefined;
  let remaining = 0;
  if (processed > 0) {
    const epochIdx = hasPublishedChange ? updateStmts.length : -1;
    if (hasPublishedChange) {
      updateStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
    }
    const remIdx = updateStmts.length;
    updateStmts.push(remainingStmt);
    const results = await db.batch(updateStmts);
    if (epochIdx >= 0) {
      cacheEpoch = parseCacheEpochFromBatchResult(
        results[epochIdx] as D1Result<{ value_json?: string }>,
      );
    }
    const remRows = (results[remIdx]?.results ?? []) as Array<{ count?: number }>;
    remaining = Number(remRows[0]?.count ?? 0);
  } else {
    const remRow = await remainingStmt.first<{ count?: number }>();
    remaining = Number(remRow?.count ?? 0);
  }

  return {
    processed,
    failed,
    remaining,
    hasPublishedChange,
    affectedIds: [...affectedIdSet],
    publishedIds: [...publishedIdSet],
    listedIds: [...listedIdSet],
    cacheEpoch,
    ftsRows,
  };
}

export async function handleRerenderStaleTask(
  data: Record<string, unknown>,
  qCtx: QueueTaskContext,
  markdownHooks?: MarkdownPluginHooks,
  onPlainTextUpdated?: (rows: readonly EntryPlainTextRow[]) => void | Promise<void>,
): Promise<void> {
  if (qCtx.job && (await qCtx.job.isCancelled())) {
    return;
  }
  const db = qCtx.db as unknown as D1Database;
  const env = qCtx.env as unknown as RinEnv;
  const targetVersion =
    typeof data.targetVersion === "number" &&
    Number.isFinite(data.targetVersion) &&
    data.targetVersion >= 1
      ? Math.min(Math.trunc(data.targetVersion), RENDER_VERSION)
      : RENDER_VERSION;
  const batchSize =
    typeof data.batchSize === "number" && Number.isFinite(data.batchSize)
      ? Math.min(25, Math.max(1, Math.trunc(data.batchSize)))
      : 10;
  const authorId =
    typeof data.authorId === "number" && Number.isInteger(data.authorId)
      ? data.authorId
      : undefined;
  const hadPublishedBefore = data.hadPublished === true;
  const forceMirrorFull = data.forceMirrorFull === true;

  const result = await rerenderStaleBatch(db, {
    targetVersion,
    batchSize,
    authorId,
    markdownHooks,
  });

  if (result.ftsRows.length > 0 && onPlainTextUpdated) {
    await onPlainTextUpdated(result.ftsRows);
  }

  const nextHadPublished = hadPublishedBefore || result.hasPublishedChange;
  const willContinue = result.remaining > 0 && result.processed > 0;
  const shouldEmitFull = !willContinue && (nextHadPublished || forceMirrorFull);
  if (qCtx.job) {
    const useFinalAdvance = shouldEmitFull && result.processed > 0;
    const bulkCompleted = useFinalAdvance ? result.processed - 1 : result.processed;
    if (bulkCompleted > 0 || result.failed > 0) {
      const nowIso = new Date().toISOString();
      await db
        .prepare(
          "UPDATE background_jobs SET completed = CAST(completed AS INTEGER) + ?, failed = CAST(failed AS INTEGER) + ?, phase = 'rerendering', updated_at = ? WHERE id = ? AND status IN ('scheduled', 'queued', 'running')",
        )
        .bind(bulkCompleted, result.failed, nowIso, qCtx.job.id)
        .run()
        .catch((err) => {
          if (!isMissingTableError(err)) throw err;
        });
    }
    if (useFinalAdvance) {
      await qCtx.job.advance("completed", { cacheScope: "full" });
    } else if (shouldEmitFull) {
      await qCtx.job.advance("skipped", { cacheScope: "full" });
    }
    if (await qCtx.job.isCancelled()) {
      return;
    }
  }

  if (willContinue) {
    await enqueueTask(env, {
      type: RERENDER_STALE_TASK,
      data: {
        targetVersion,
        batchSize,
        ...(authorId !== undefined ? { authorId } : {}),
        hadPublished: nextHadPublished,
        ...(forceMirrorFull ? { forceMirrorFull: true } : {}),
      },
      ...(qCtx.job
        ? { _job: { id: qCtx.job.id, generation: qCtx.job.generation, managed: true } }
        : {}),
    });
    return;
  }

  if (qCtx.job) {
    if (result.failed > 0 && result.processed === 0) {
      await qCtx.job.fail("Failed to re-render outdated entries");
    } else {
      await qCtx.job.complete();
    }
  }
}

export async function collectEntriesCacheNotices(input: {
  db: RinD1Database;
  notices: CacheNoticeDTO[];
}): Promise<void> {
  const db = input.db as unknown as D1Database;
  let outdatedCount = 0;
  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS cnt FROM entry_translations WHERE render_version < ?")
      .bind(RENDER_VERSION)
      .first<{ cnt?: number }>();
    outdatedCount = Number(row?.cnt ?? 0);
  } catch (err) {
    if (isMissingTableError(err)) return;
    throw err;
  }
  if (outdatedCount <= 0) return;

  const active = await findActiveJobByDedupeKey(db, RERENDER_STALE_TASK).catch(() => null);
  if (active) return;

  input.notices.push({
    id: "entries:stale-renders",
    pluginId: "entries",
    tone: "warning",
    title: "adminEntries.staleRendersTitle",
    description: "adminEntries.staleRendersDesc",
    params: { count: outdatedCount },
    action: {
      label: "adminEntries.staleRendersAction",
      endpoint: "/api/v1/admin/entries/stale-renders/rerender?background=1",
      method: "POST",
      kind: "rerender",
    },
    detailTab: "cache",
  });
}
