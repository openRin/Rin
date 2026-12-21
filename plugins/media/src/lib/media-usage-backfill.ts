import type { MediaReferenceKind, RinD1Database } from "@openrin/contracts";
import { batchStatements } from "@openrin/db";
import type { QueueTaskJobHandle } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { enqueueTask } from "@openrin/server/task-queue";
import {
  collectMediaRefContributors,
  MEDIA_REF_CHUNK_HELPERS,
  type MediaEventEmitter,
} from "./media-hooks.ts";
import {
  type LiveLightweightMediaRef,
  queryLiveLightweightMediaRefs,
  SETTING_KEY_TO_KIND,
} from "./media-live-refs.ts";
import { buildMultiRowMediaRefInsertStatements } from "./media-refs.ts";

export { SETTING_KEY_TO_KIND };

const BACKFILL_SETTINGS_KEY = "media.refs_backfilling";
const INDEXED_SETTINGS_KEY = "media.refs_indexed";
const MEDIA_BACKFILL_TASK = "media:backfill-refs";
const REASON_KEY = "adminMedia.taskBackfillRefsReason";
const RUNNING_SUMMARY_KEY = "adminMedia.taskBackfillRefsRunning";
const DONE_SUMMARY_KEY = "adminMedia.taskBackfillRefsDone";

export type MediaBackfillStage = string;
export type BackfillRefRecord = LiveLightweightMediaRef;

export interface MediaBackfillJobOptions {
  job?: QueueTaskJobHandle;
  scannedRecords?: number;
  indexedRefs?: number;
  isFinalAttempt?: boolean;
}

function stagePhaseKey(stage: string): string {
  if (stage === "light") return "adminMedia.backfillStageLight";
  if (stage === "entries") return "adminMedia.backfillStageEntries";
  if (stage === "moments") return "adminMedia.backfillStageMoments";
  if (stage === "comments") return "adminMedia.backfillStageComments";
  return stage;
}

function buildMeta(summary: string, scanned: number, refs: number): Record<string, unknown> {
  return { reason: REASON_KEY, summary, summaryParams: { scanned, refs } };
}

function jobEnvelope(job?: QueueTaskJobHandle) {
  return job ? { _job: { id: job.id, generation: job.generation, managed: true } } : {};
}

export function insertMediaRefStmt(
  rawDb: D1Database,
  key: string,
  kind: MediaReferenceKind,
  id: number,
  label: string,
): D1PreparedStatement {
  return rawDb
    .prepare(
      "INSERT OR IGNORE INTO media_references (media_key, ref_kind, ref_id, ref_label) VALUES (?, ?, ?, ?)",
    )
    .bind(key, kind, id, label);
}

export async function collectLightweightMediaRefs(
  rawDb: D1Database,
  emitOverride?: MediaEventEmitter | null,
): Promise<BackfillRefRecord[]> {
  return queryLiveLightweightMediaRefs(rawDb, emitOverride);
}

async function flushStatements(rawDb: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  if (stmts.length > 0) await batchStatements(rawDb, stmts, 50);
}

async function clearBackfillingFlag(rawDb: D1Database): Promise<void> {
  await rawDb
    .prepare(`DELETE FROM site_settings WHERE key = '${BACKFILL_SETTINGS_KEY}'`)
    .run()
    .catch(() => {});
}

async function finalizeBackfill(rawDb: D1Database): Promise<void> {
  const nowIso = new Date().toISOString();
  await flushStatements(rawDb, [
    rawDb
      .prepare(
        `INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('${INDEXED_SETTINGS_KEY}', 'true', 0, ?)`,
      )
      .bind(nowIso),
    rawDb.prepare(`DELETE FROM site_settings WHERE key = '${BACKFILL_SETTINGS_KEY}'`),
  ]);
}

async function completeJob(job: QueueTaskJobHandle | undefined, scanned: number, refs: number) {
  if (!job) return;
  await job.setPhase("adminMedia.backfillStageDone");
  await job.complete(buildMeta(DONE_SUMMARY_KEY, scanned, refs));
}

export async function runMediaRefsBackfillChunk(
  rawDb: D1Database,
  env: RinEnv,
  offset: number,
  batchSize = 10,
  stage: MediaBackfillStage = "light",
  afterId?: number,
  emitOverride?: MediaEventEmitter | null,
  jobOptions?: MediaBackfillJobOptions,
): Promise<{ done: boolean; processedEntries: number }> {
  const job = jobOptions?.job;
  const prevScanned = Math.max(0, Number(jobOptions?.scannedRecords ?? 0) || 0);
  const prevRefs = Math.max(0, Number(jobOptions?.indexedRefs ?? 0) || 0);
  if (job && (await job.isCancelled())) {
    await clearBackfillingFlag(rawDb);
    return { done: true, processedEntries: 0 };
  }

  try {
    const safeOffset = Math.max(0, Math.floor(offset));
    const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
    const safeAfterId = useKeyset ? Math.floor(afterId) : 0;
    const safeLimit = Math.max(1, Math.min(50, Math.floor(batchSize)));
    const { chunkContributors } = await collectMediaRefContributors(rawDb, emitOverride);
    const totalStages = 1 + chunkContributors.length;

    if (stage === "light") {
      const indexedRow = await rawDb
        .prepare(
          `SELECT value_json FROM site_settings WHERE key = '${INDEXED_SETTINGS_KEY}' LIMIT 1`,
        )
        .first<{ value_json?: string }>()
        .catch(() => null);
      if (indexedRow?.value_json === "true" || indexedRow?.value_json === "1") {
        await clearBackfillingFlag(rawDb);
        await completeJob(job, 0, 0);
        return { done: true, processedEntries: 0 };
      }
      await job?.setTotal(totalStages);
      const refs = await collectLightweightMediaRefs(rawDb, emitOverride);
      await flushStatements(rawDb, [
        rawDb.prepare("DELETE FROM media_references"),
        ...buildMultiRowMediaRefInsertStatements(
          rawDb,
          refs.map((r) => ({ key: r.mediaKey, kind: r.kind, id: r.id, label: r.label })),
        ),
      ]);
      const nextRefs = prevRefs + refs.length;
      const nextScanned = prevScanned + refs.length;
      const firstContrib = chunkContributors[0];
      if (!firstContrib) {
        await finalizeBackfill(rawDb);
        await completeJob(job, nextScanned, nextRefs);
        return { done: true, processedEntries: 0 };
      }
      if (job) {
        await job.advance("completed");
        await job.setPhase(
          stagePhaseKey(firstContrib.id),
          buildMeta(RUNNING_SUMMARY_KEY, nextScanned, nextRefs),
        );
      }
      await enqueueTask(env, {
        type: MEDIA_BACKFILL_TASK,
        data: {
          stage: firstContrib.id,
          offset: 0,
          afterId: 0,
          batchSize: 20,
          scannedRecords: nextScanned,
          indexedRefs: nextRefs,
        },
        ...jobEnvelope(job),
      });
      return { done: false, processedEntries: 0 };
    }

    const currentIdx = chunkContributors.findIndex((c) => c.id === stage);
    if (currentIdx < 0) {
      await finalizeBackfill(rawDb);
      await completeJob(job, prevScanned, prevRefs);
      return { done: true, processedEntries: 0 };
    }
    const current = chunkContributors[currentIdx]!;
    const res = await current.collect({
      db: rawDb as unknown as RinD1Database,
      limit: safeLimit,
      offset: safeOffset,
      afterId: useKeyset ? safeAfterId : undefined,
      helpers: MEDIA_REF_CHUNK_HELPERS,
    });
    const processed = res.processedCount ?? res.rows.length;
    const nextScanned = prevScanned + processed;
    const nextRefs = prevRefs + res.rows.length;
    const stmts = buildMultiRowMediaRefInsertStatements(rawDb, res.rows);
    const nextContrib = res.hasMore ? null : (chunkContributors[currentIdx + 1] ?? null);
    const isDone = !res.hasMore && !nextContrib;
    if (isDone) {
      const nowIso = new Date().toISOString();
      stmts.push(
        rawDb
          .prepare(
            `INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('${INDEXED_SETTINGS_KEY}', 'true', 0, ?)`,
          )
          .bind(nowIso),
        rawDb.prepare(`DELETE FROM site_settings WHERE key = '${BACKFILL_SETTINGS_KEY}'`),
      );
    }
    await flushStatements(rawDb, stmts);

    if (isDone) {
      await completeJob(job, nextScanned, nextRefs);
    } else if (res.hasMore) {
      await job?.setPhase(
        stagePhaseKey(current.id),
        buildMeta(RUNNING_SUMMARY_KEY, nextScanned, nextRefs),
      );
      await enqueueTask(env, {
        type: MEDIA_BACKFILL_TASK,
        data: {
          stage: current.id,
          offset: res.nextOffset,
          afterId: res.nextAfterId,
          batchSize: safeLimit,
          scannedRecords: nextScanned,
          indexedRefs: nextRefs,
        },
        ...jobEnvelope(job),
      });
    } else if (nextContrib) {
      if (job) {
        await job.advance("completed");
        await job.setPhase(
          stagePhaseKey(nextContrib.id),
          buildMeta(RUNNING_SUMMARY_KEY, nextScanned, nextRefs),
        );
      }
      await enqueueTask(env, {
        type: MEDIA_BACKFILL_TASK,
        data: {
          stage: nextContrib.id,
          offset: 0,
          afterId: 0,
          batchSize: 20,
          scannedRecords: nextScanned,
          indexedRefs: nextRefs,
        },
        ...jobEnvelope(job),
      });
    }
    return { done: isDone, processedEntries: processed };
  } catch (err) {
    if (jobOptions?.isFinalAttempt && job) {
      await job.fail(err instanceof Error ? err.message : String(err)).catch(() => {});
    }
    throw err;
  }
}
