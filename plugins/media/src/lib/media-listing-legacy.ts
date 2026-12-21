import type { MediaReferenceDTO, MediaReferenceKind, RinD1Database } from "@openrin/contracts";
import { batchStatements } from "@openrin/db";
import { encodeStorageKey } from "@openrin/server/storage";
import {
  collectMediaRefContributors,
  MEDIA_REF_CHUNK_HELPERS,
  type MediaEventEmitter,
} from "./media-hooks.ts";
import {
  type BackfillRefRecord,
  collectLightweightMediaRefs,
  insertMediaRefStmt,
} from "./media-usage-backfill.ts";

interface RawMediaLookupRow {
  key: string;
  url: string;
}

/**
 * Compact fallback reference scan for small/unindexed databases (or missing
 * `media_references` table). Delegates table scans to plugin-registered
 * `media:collect-live-refs` contributors.
 */
export async function scanLegacyMediaReferences(
  rawDb: D1Database,
  mediaRows: readonly RawMediaLookupRow[],
  refsByAsset: MediaReferenceDTO[][],
  hasRefTable: boolean,
  emitOverride?: MediaEventEmitter | null,
): Promise<void> {
  const keyToAssetIdxs = new Map<string, number[]>();
  for (let i = 0; i < mediaRows.length; i++) {
    const row = mediaRows[i]!;
    for (const candidate of [row.key, row.url, `/blob/${encodeStorageKey(row.key)}`]) {
      if (!candidate) continue;
      const list = keyToAssetIdxs.get(candidate);
      if (list) {
        if (!list.includes(i)) list.push(i);
      } else {
        keyToAssetIdxs.set(candidate, [i]);
      }
    }
  }

  const seenPerAsset = mediaRows.map(() => new Set<string>());
  const record = (mediaKey: string, kind: MediaReferenceKind, id: number, label: string) => {
    const assetIdxs = keyToAssetIdxs.get(mediaKey);
    if (!assetIdxs) return;
    const dedupeKey = `${kind}:${id}:${label}`;
    for (const idx of assetIdxs) {
      if (seenPerAsset[idx]!.has(dedupeKey)) continue;
      seenPerAsset[idx]!.add(dedupeKey);
      refsByAsset[idx]!.push({ kind, ...(id > 0 ? { id } : {}), label });
    }
  };

  const allRecords: BackfillRefRecord[] = [];
  const { chunkContributors } = await collectMediaRefContributors(rawDb, emitOverride);
  for (const contrib of chunkContributors) {
    if (!contrib.scanAll) continue;
    const recs = await contrib.scanAll({
      db: rawDb as unknown as RinD1Database,
      helpers: MEDIA_REF_CHUNK_HELPERS,
    });
    allRecords.push(...recs);
    for (const r of recs) record(r.mediaKey, r.kind, r.id, r.label);
  }

  const lightRefs = await collectLightweightMediaRefs(rawDb, emitOverride);
  allRecords.push(...lightRefs);
  for (const r of lightRefs) record(r.mediaKey, r.kind, r.id, r.label);

  if (hasRefTable) {
    const stmts = allRecords.map((r) =>
      insertMediaRefStmt(rawDb, r.mediaKey, r.kind, r.id, r.label),
    );
    stmts.push(
      rawDb
        .prepare(
          "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_indexed', 'true', 0, ?)",
        )
        .bind(new Date().toISOString()),
    );
    await batchStatements(rawDb, stmts, 50);
  }
}
