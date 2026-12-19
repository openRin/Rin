import { batchStatements, chunkArray } from "@openrin/db";
import { encodeStorageKey } from "@openrin/server/storage";
import {
  buildLiveRefStatements,
  extractLiveRefsFromBatchResults,
  INDEXED_ONLY_REF_KINDS,
} from "./media-live-refs.ts";

interface NarrowMediaAssetRow {
  id: number;
  key: string;
  url: string;
}

export interface FindUnusedMediaOptions {
  uploaderId?: number;
  maxUnused?: number;
  chunkSize?: number;
}

export interface FindUnusedMediaResult {
  unusedIds: number[];
  usedFastPath: boolean;
}

const DEFAULT_MAX_UNUSED = 5000;
const DEFAULT_CHUNK_SIZE = 1000;
const INDEXED_KINDS_SQL = INDEXED_ONLY_REF_KINDS.map((k) => `'${k}'`).join(", ");

function buildMediaChunkStatement(
  rawDb: D1Database,
  lastId: number | null,
  chunkSize: number,
  uploaderId?: number,
): D1PreparedStatement {
  const where: string[] = [];
  const args: unknown[] = [];
  if (lastId !== null) {
    where.push("id > ?");
    args.push(lastId);
  }
  if (uploaderId !== undefined) {
    where.push("uploader_id = ?");
    args.push(uploaderId);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  args.push(chunkSize);
  return rawDb
    .prepare(`SELECT id, key, url FROM media_assets ${whereSql} ORDER BY id ASC LIMIT ?`)
    .bind(...args);
}

function collectCandidateKeys(row: NarrowMediaAssetRow): string[] {
  const keys = new Set<string>();
  if (row.key) {
    keys.add(row.key);
    keys.add(`/blob/${encodeStorageKey(row.key)}`);
  }
  if (row.url) keys.add(row.url);
  return [...keys];
}

export async function findUnusedMediaAssetIds(
  rawDb: D1Database,
  options: FindUnusedMediaOptions = {},
): Promise<FindUnusedMediaResult> {
  const maxUnused = Math.max(0, options.maxUnused ?? DEFAULT_MAX_UNUSED);
  const chunkSize = Math.max(1, options.chunkSize ?? DEFAULT_CHUNK_SIZE);

  const refsIndexedStmt = rawDb.prepare(
    "SELECT value_json FROM site_settings WHERE key = 'media.refs_indexed' LIMIT 1",
  );
  const { usersStmt, settingsStmt, friendsStmt } = buildLiveRefStatements(rawDb);
  const firstChunkStmt = buildMediaChunkStatement(rawDb, null, chunkSize, options.uploaderId);

  let results: D1Result<unknown>[];
  let hasFriendsTable = true;
  try {
    results = await rawDb.batch([
      refsIndexedStmt,
      usersStmt,
      settingsStmt,
      friendsStmt,
      firstChunkStmt,
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("no such table: friends")) throw err;
    hasFriendsTable = false;
    results = await rawDb.batch([refsIndexedStmt, usersStmt, settingsStmt, firstChunkStmt]);
  }

  const refsIndexedVal = (results[0]?.results?.[0] as { value_json?: string } | undefined)
    ?.value_json;
  const isRefsIndexed = refsIndexedVal === "true" || refsIndexedVal === "1";
  if (!isRefsIndexed) {
    return { unusedIds: [], usedFastPath: false };
  }
  if (maxUnused === 0) {
    return { unusedIds: [], usedFastPath: true };
  }

  const usersRes = results[1];
  const settingsRes = results[2];
  const friendsRes = hasFriendsTable ? results[3] : undefined;
  const firstChunkRes = results[hasFriendsTable ? 4 : 3];

  const liveRefKeys = new Set(
    extractLiveRefsFromBatchResults(usersRes, settingsRes, friendsRes).map((r) => r.mediaKey),
  );

  const unusedIds: number[] = [];
  let rows = (firstChunkRes?.results ?? []) as NarrowMediaAssetRow[];

  while (rows.length > 0) {
    const candidates: Array<{ id: number; keys: string[] }> = [];
    const lookupKeys = new Set<string>();
    for (const row of rows) {
      const keys = collectCandidateKeys(row);
      if (keys.some((k) => liveRefKeys.has(k))) continue;
      candidates.push({ id: row.id, keys });
      for (const k of keys) lookupKeys.add(k);
    }

    if (candidates.length > 0) {
      const indexedRefKeys = new Set<string>();
      if (lookupKeys.size > 0) {
        const refStmts = chunkArray([...lookupKeys], 80).map((chunk) =>
          rawDb
            .prepare(
              `SELECT DISTINCT media_key FROM media_references WHERE media_key IN (${chunk.map(() => "?").join(", ")}) AND ref_kind IN (${INDEXED_KINDS_SQL})`,
            )
            .bind(...chunk),
        );
        try {
          const refResults = await batchStatements(rawDb, refStmts, 50);
          for (const res of refResults) {
            for (const row of (res.results ?? []) as Array<{ media_key: string }>) {
              indexedRefKeys.add(row.media_key);
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes("no such table: media_references")) {
            return { unusedIds: [], usedFastPath: false };
          }
          throw err;
        }
      }

      for (const candidate of candidates) {
        if (candidate.keys.some((k) => indexedRefKeys.has(k))) continue;
        unusedIds.push(candidate.id);
        if (unusedIds.length >= maxUnused) {
          return { unusedIds, usedFastPath: true };
        }
      }
    }

    if (rows.length < chunkSize) break;
    const lastId = rows[rows.length - 1]!.id;
    const nextRes = await buildMediaChunkStatement(
      rawDb,
      lastId,
      chunkSize,
      options.uploaderId,
    ).all<NarrowMediaAssetRow>();
    rows = (nextRes.results ?? []) as NarrowMediaAssetRow[];
  }

  return { unusedIds, usedFastPath: true };
}
