import type { MediaReferenceKind, RinD1Database } from "@openrin/contracts";
import { batchStatements } from "@openrin/db";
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

export type MediaBackfillStage = string;

export type BackfillRefRecord = LiveLightweightMediaRef;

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

export async function runMediaRefsBackfillChunk(
  rawDb: D1Database,
  env: RinEnv,
  offset: number,
  batchSize = 10,
  stage: MediaBackfillStage = "light",
  afterId?: number,
  emitOverride?: MediaEventEmitter | null,
): Promise<{ done: boolean; processedEntries: number }> {
  const safeOffset = Math.max(0, Math.floor(offset));
  const useKeyset = typeof afterId === "number" && Number.isFinite(afterId) && afterId >= 0;
  const safeAfterId = useKeyset ? Math.floor(afterId) : 0;
  const safeLimit = Math.max(1, Math.min(50, Math.floor(batchSize)));
  const { chunkContributors } = await collectMediaRefContributors(rawDb, emitOverride);

  if (stage === "light") {
    const refs = await collectLightweightMediaRefs(rawDb, emitOverride);
    const stmts: D1PreparedStatement[] = [
      rawDb.prepare("DELETE FROM media_references"),
      ...buildMultiRowMediaRefInsertStatements(
        rawDb,
        refs.map((r) => ({ key: r.mediaKey, kind: r.kind, id: r.id, label: r.label })),
      ),
    ];
    await flushStatements(rawDb, stmts);
    const firstContrib = chunkContributors[0];
    if (!firstContrib) {
      await finalizeBackfill(rawDb);
      return { done: true, processedEntries: 0 };
    }
    await enqueueTask(env, {
      type: MEDIA_BACKFILL_TASK,
      data: { stage: firstContrib.id, offset: 0, afterId: 0, batchSize: 20 },
    });
    return { done: false, processedEntries: 0 };
  }

  const currentIdx = chunkContributors.findIndex((c) => c.id === stage);
  if (currentIdx < 0) {
    await finalizeBackfill(rawDb);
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

  if (res.hasMore) {
    await enqueueTask(env, {
      type: MEDIA_BACKFILL_TASK,
      data: {
        stage: current.id,
        offset: res.nextOffset,
        afterId: res.nextAfterId,
        batchSize: safeLimit,
      },
    });
  } else if (nextContrib) {
    await enqueueTask(env, {
      type: MEDIA_BACKFILL_TASK,
      data: {
        stage: nextContrib.id,
        offset: 0,
        afterId: 0,
        batchSize: 20,
      },
    });
  }

  return { done: isDone, processedEntries: res.processedCount ?? res.rows.length };
}
