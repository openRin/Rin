import type { ReorderFriendInput, ReorderFriendResponse } from "@openrin/blog-core/contracts";
import { parseCacheEpochFromBatchResult, prepareCacheEpochBumpStatement } from "@openrin/core";
import { chunkArray, type RinDatabase } from "@openrin/db";
import { AppError } from "@openrin/server/errors";
import {
  generateKeyBetween,
  generateNKeysBetween,
  isValidOrderKey,
} from "../lib/fractional-index.ts";

export const FRIENDS_ORDER_BY =
  "CASE WHEN rank_key = '' THEN 1 ELSE 0 END ASC, rank_key ASC, sort_order ASC, created_at DESC, id DESC";
export const FRIENDS_LEGACY_ORDER_BY = "sort_order ASC, created_at DESC, id DESC";

const MAX_RANK_KEY_LENGTH = 32;
const REBALANCE_BATCH_CHUNK = 80;

export function isMissingRankKeyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such column.*rank_key/i.test(msg);
}

export async function resolveNextAppendRankKey(db: RinDatabase): Promise<string | null> {
  try {
    const res = await db
      .prepare("SELECT rank_key FROM friends WHERE rank_key != '' ORDER BY rank_key DESC LIMIT 1")
      .first<{ rank_key?: string }>();
    const lastKey = typeof res?.rank_key === "string" ? res.rank_key : "";
    return lastKey && isValidOrderKey(lastKey)
      ? generateKeyBetween(lastKey, null)
      : generateKeyBetween(null, null);
  } catch (err) {
    if (isMissingRankKeyError(err)) return null;
    throw err;
  }
}

interface RankRow {
  id: number;
  rank_key: string;
}

function buildReorderedList(
  rows: RankRow[],
  target: RankRow,
  beforeId: number | null,
  afterId: number | null,
): RankRow[] {
  const others = rows.filter((r) => r.id !== target.id);
  if (beforeId !== null) {
    const idx = others.findIndex((r) => r.id === beforeId);
    others.splice(idx + 1, 0, target);
    return others;
  }
  if (afterId !== null) {
    const idx = others.findIndex((r) => r.id === afterId);
    others.splice(idx, 0, target);
    return others;
  }
  others.push(target);
  return others;
}

export async function reorderFriend(
  db: RinDatabase,
  input: ReorderFriendInput,
): Promise<ReorderFriendResponse> {
  const id = input.id;
  const beforeId = input.beforeId ?? null;
  const afterId = input.afterId ?? null;

  if (
    beforeId === id ||
    afterId === id ||
    (beforeId !== null && afterId !== null && beforeId === afterId)
  ) {
    throw new AppError("VALIDATION_ERROR", 400, "friends.invalidPayload");
  }

  const listRes = await db
    .prepare(`SELECT id, rank_key FROM friends ORDER BY ${FRIENDS_ORDER_BY}`)
    .all<RankRow>();
  const rows = listRes.results ?? [];

  const target = rows.find((r) => r.id === id);
  if (!target) {
    throw new AppError("NOT_FOUND", 404, "friends.notFound");
  }
  if (beforeId !== null && !rows.some((r) => r.id === beforeId)) {
    throw new AppError("VALIDATION_ERROR", 400, "friends.invalidPayload");
  }
  if (afterId !== null && !rows.some((r) => r.id === afterId)) {
    throw new AppError("VALIDATION_ERROR", 400, "friends.invalidPayload");
  }

  let needsRebalance = false;
  for (let i = 0; i < rows.length; i += 1) {
    const key = rows[i]!.rank_key;
    if (!isValidOrderKey(key) || (i > 0 && rows[i - 1]!.rank_key >= key)) {
      needsRebalance = true;
      break;
    }
  }

  const nowIso = new Date().toISOString();

  if (!needsRebalance) {
    const others = rows.filter((r) => r.id !== id);
    let beforeKey: string | null = null;
    let afterKey: string | null = null;

    if (beforeId !== null && afterId !== null) {
      beforeKey = others.find((r) => r.id === beforeId)?.rank_key ?? null;
      afterKey = others.find((r) => r.id === afterId)?.rank_key ?? null;
    } else if (beforeId !== null) {
      const idx = others.findIndex((r) => r.id === beforeId);
      beforeKey = others[idx]?.rank_key ?? null;
      afterKey = others[idx + 1]?.rank_key ?? null;
    } else if (afterId !== null) {
      const idx = others.findIndex((r) => r.id === afterId);
      beforeKey = idx > 0 ? (others[idx - 1]?.rank_key ?? null) : null;
      afterKey = others[idx]?.rank_key ?? null;
    } else {
      beforeKey = others[others.length - 1]?.rank_key ?? null;
      afterKey = null;
    }

    if (beforeKey === null || afterKey === null || beforeKey < afterKey) {
      const nextKey = generateKeyBetween(beforeKey, afterKey);
      if (nextKey.length <= MAX_RANK_KEY_LENGTH) {
        const results = await db.batch([
          db
            .prepare("UPDATE friends SET rank_key = ?, updated_at = ? WHERE id = ?")
            .bind(nextKey, nowIso, id),
          prepareCacheEpochBumpStatement(db, nowIso),
        ]);
        const cacheEpoch = parseCacheEpochFromBatchResult(
          results[1] as D1Result<{ value_json?: string }>,
        );
        return { ok: true, id, rankKey: nextKey, rebalanced: false, cacheEpoch };
      }
    }
  }

  const ordered = buildReorderedList(rows, target, beforeId, afterId);
  const freshKeys = generateNKeysBetween(null, null, ordered.length);
  let assignedKey = "";
  const updateStmts: D1PreparedStatement[] = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const row = ordered[i]!;
    const key = freshKeys[i]!;
    if (row.id === id) assignedKey = key;
    if (row.rank_key !== key) {
      updateStmts.push(
        db
          .prepare("UPDATE friends SET rank_key = ?, updated_at = ? WHERE id = ?")
          .bind(key, nowIso, row.id),
      );
    }
  }

  const chunks = chunkArray(updateStmts, REBALANCE_BATCH_CHUNK);
  let cacheEpoch = 0;
  if (chunks.length === 0) {
    const res = await db.batch([prepareCacheEpochBumpStatement(db, nowIso)]);
    cacheEpoch = parseCacheEpochFromBatchResult(res[0] as D1Result<{ value_json?: string }>);
  } else {
    for (let i = 0; i < chunks.length; i += 1) {
      const isLast = i === chunks.length - 1;
      const batch = isLast
        ? [...chunks[i]!, prepareCacheEpochBumpStatement(db, nowIso)]
        : chunks[i]!;
      const res = await db.batch(batch);
      if (isLast) {
        cacheEpoch = parseCacheEpochFromBatchResult(
          res[res.length - 1] as D1Result<{ value_json?: string }>,
        );
      }
    }
  }

  return { ok: true, id, rankKey: assignedKey, rebalanced: true, cacheEpoch };
}
