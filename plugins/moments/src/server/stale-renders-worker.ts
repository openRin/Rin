import type { MomentTranslationsMap } from "@openrin/blog-core/contracts";
import type { CacheNoticeDTO, RinD1Database } from "@openrin/contracts";
import {
  isMissingTableError,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  safeJson,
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
import { isMissingMomentRenderVersionColumnError } from "./moments-helpers.ts";

export const RERENDER_STALE_MOMENTS_TASK = "moments:rerender-stale";

export interface RerenderMomentsBatchResult {
  processed: number;
  failed: number;
  remaining: number;
  cacheEpoch?: number;
}

export async function rerenderStaleMomentsBatch(
  db: D1Database,
  options: {
    targetVersion: number;
    batchSize: number;
    authorId?: number;
    markdownHooks?: MarkdownPluginHooks;
  },
): Promise<RerenderMomentsBatchResult> {
  const isScoped = typeof options.authorId === "number" && Number.isInteger(options.authorId);
  const authorFilter = isScoped ? sql` AND author_id = ${options.authorId!}` : sql``;
  const rows = await queryAll<{
    id: number;
    content_md: string;
    translations_json: string | null;
  }>(
    db,
    sql`SELECT id, content_md, translations_json FROM moments WHERE render_version < ${options.targetVersion}${authorFilter} ORDER BY id ASC LIMIT ${options.batchSize}`,
  );

  const compileOpts = { ...options.markdownHooks, allowStyleBlocks: true };
  const nowIso = new Date().toISOString();
  const updateStmts: D1PreparedStatement[] = [];
  let processed = 0;
  let failed = 0;

  for (const row of rows) {
    try {
      const compiled = await renderMarkdownEdgeFallback(row.content_md, compileOpts);
      const parsedTranslations = safeJson<Record<string, { contentMd?: string } | undefined>>(
        row.translations_json,
        {},
      );
      const nextTranslations: MomentTranslationsMap = {};
      if (parsedTranslations && typeof parsedTranslations === "object") {
        for (const [loc, tr] of Object.entries(parsedTranslations)) {
          const contentMd = typeof tr?.contentMd === "string" ? tr.contentMd.trim() : "";
          if (!contentMd) continue;
          const trCompiled = await renderMarkdownEdgeFallback(contentMd, compileOpts);
          (nextTranslations as Record<string, { contentMd: string; renderedHtml: string }>)[loc] = {
            contentMd,
            renderedHtml: trCompiled.renderedHtml,
          };
        }
      }
      updateStmts.push(
        prepUpdate(
          db,
          "moments",
          {
            rendered_html: compiled.renderedHtml,
            translations_json: JSON.stringify(nextTranslations),
            render_version: RENDER_VERSION,
            updated_at: nowIso,
          },
          { id: row.id },
        ),
      );
      processed += 1;
    } catch (err) {
      failed += 1;
      console.error(`[moments:stale-renders] Failed to rerender moment ${row.id}:`, err);
    }
  }

  const remainingStmt = !isScoped
    ? db
        .prepare("SELECT COUNT(*) AS count FROM moments WHERE render_version < ?")
        .bind(options.targetVersion)
    : db
        .prepare("SELECT COUNT(*) AS count FROM moments WHERE render_version < ? AND author_id = ?")
        .bind(options.targetVersion, options.authorId!);

  let cacheEpoch: number | undefined;
  let remaining = 0;
  if (processed > 0) {
    const epochIdx = updateStmts.length;
    updateStmts.push(prepareCacheEpochBumpStatement(db, nowIso));
    const remIdx = updateStmts.length;
    updateStmts.push(remainingStmt);
    const results = await db.batch(updateStmts);
    cacheEpoch = parseCacheEpochFromBatchResult(
      results[epochIdx] as D1Result<{ value_json?: string }>,
    );
    const remRows = (results[remIdx]?.results ?? []) as Array<{ count?: number }>;
    remaining = Number(remRows[0]?.count ?? 0);
  } else {
    const remRow = await remainingStmt.first<{ count?: number }>();
    remaining = Number(remRow?.count ?? 0);
  }

  return { processed, failed, remaining, cacheEpoch };
}

export async function handleRerenderStaleMomentsTask(
  data: Record<string, unknown>,
  qCtx: QueueTaskContext,
  markdownHooks?: MarkdownPluginHooks,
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
  const hadProcessedBefore = data.hadProcessed === true;

  const result = await rerenderStaleMomentsBatch(db, {
    targetVersion,
    batchSize,
    authorId,
    markdownHooks,
  });

  const nextHadProcessed = hadProcessedBefore || result.processed > 0;
  const willContinue = result.remaining > 0 && result.processed > 0;
  if (qCtx.job) {
    const useFinalAdvance = !willContinue && nextHadProcessed && result.processed > 0;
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
      await qCtx.job.advance("completed", { cacheScope: "moments" });
    } else if (!willContinue && nextHadProcessed) {
      await qCtx.job.advance("skipped", { cacheScope: "moments" });
    }
    if (await qCtx.job.isCancelled()) {
      return;
    }
  }

  if (willContinue) {
    await enqueueTask(env, {
      type: RERENDER_STALE_MOMENTS_TASK,
      data: {
        targetVersion,
        batchSize,
        ...(authorId !== undefined ? { authorId } : {}),
        hadProcessed: nextHadProcessed,
      },
      ...(qCtx.job
        ? { _job: { id: qCtx.job.id, generation: qCtx.job.generation, managed: true } }
        : {}),
    });
    return;
  }

  if (qCtx.job) {
    if (result.failed > 0 && result.processed === 0) {
      await qCtx.job.fail("Failed to re-render outdated moments");
    } else {
      await qCtx.job.complete();
    }
  }
}

export async function collectMomentsCacheNotices(input: {
  db: RinD1Database;
  notices: CacheNoticeDTO[];
}): Promise<void> {
  const db = input.db as unknown as D1Database;
  let outdatedCount = 0;
  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS cnt FROM moments WHERE render_version < ?")
      .bind(RENDER_VERSION)
      .first<{ cnt?: number }>();
    outdatedCount = Number(row?.cnt ?? 0);
  } catch (err) {
    if (isMissingTableError(err) || isMissingMomentRenderVersionColumnError(err)) {
      return;
    }
    throw err;
  }
  if (outdatedCount <= 0) return;

  let active = null;
  try {
    active = await findActiveJobByDedupeKey(db, RERENDER_STALE_MOMENTS_TASK);
  } catch (err) {
    if (!isMissingTableError(err)) {
      console.warn("[moments:stale-renders] Failed to check active rerender job:", err);
    }
  }
  if (active) return;

  input.notices.push({
    id: "moments:stale-renders",
    pluginId: "moments",
    tone: "warning",
    title: "adminMoments.staleRendersTitle",
    description: "adminMoments.staleRendersDesc",
    params: { count: outdatedCount },
    action: {
      label: "adminMoments.staleRendersAction",
      endpoint: "/api/v1/admin/moments/stale-renders/rerender?background=1",
      method: "POST",
      kind: "rerender",
    },
    detailTab: "cache",
  });
}
