import type { MediaReferenceDTO, MediaReferenceKind } from "@openrin/contracts";
import { batchStatements } from "@openrin/db";
import { encodeStorageKey } from "@openrin/server/storage";
import { compactExcerpt, extractReferencedMediaKeys } from "./media-refs.ts";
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
 * Compact fallback reference scan for small/unindexed databases (<= 20 entry translations
 * or missing `media_references` table). Reuses `extractReferencedMediaKeys` and
 * `collectLightweightMediaRefs` instead of maintaining a separate 6-table matcher.
 */
export async function scanLegacyMediaReferences(
  rawDb: D1Database,
  mediaRows: readonly RawMediaLookupRow[],
  refsByAsset: MediaReferenceDTO[][],
  hasRefTable: boolean,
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

  const [entryCoversRes, momentsRes, commentsRes, trRes] = await rawDb.batch([
    rawDb.prepare("SELECT id, slug, cover_image FROM entries"),
    rawDb.prepare("SELECT id, content_md, media_json, translations_json FROM moments"),
    rawDb.prepare(
      "SELECT id, content FROM comments WHERE instr(content, '/') > 0 OR instr(content, '.') > 0",
    ),
    rawDb.prepare(
      "SELECT entry_id, title, CASE WHEN content_md != '' THEN content_md ELSE rendered_html END AS body FROM entry_translations ORDER BY sort_order ASC, id ASC",
    ),
  ]);

  const allRecords: BackfillRefRecord[] = [];
  const entryLabelById = new Map<number, string>();
  const entryTextsById = new Map<number, Array<string | null>>();
  for (const tr of (trRes?.results ?? []) as Array<{
    entry_id: number;
    title: string;
    body: string;
  }>) {
    if (!entryLabelById.has(tr.entry_id) && tr.title.trim()) {
      entryLabelById.set(tr.entry_id, tr.title.trim());
    }
    const list = entryTextsById.get(tr.entry_id) ?? [];
    list.push(tr.body);
    entryTextsById.set(tr.entry_id, list);
  }
  for (const entry of (entryCoversRes?.results ?? []) as Array<{
    id: number;
    slug: string;
    cover_image: string | null;
  }>) {
    const label = entryLabelById.get(entry.id) ?? (entry.slug || `#${entry.id}`);
    const texts = [entry.cover_image, ...(entryTextsById.get(entry.id) ?? [])];
    for (const mediaKey of extractReferencedMediaKeys(texts)) {
      allRecords.push({ mediaKey, kind: "entry", id: entry.id, label });
      record(mediaKey, "entry", entry.id, label);
    }
  }
  for (const m of (momentsRes?.results ?? []) as Array<{
    id: number;
    content_md: string;
    media_json: string;
    translations_json: string;
  }>) {
    const label = compactExcerpt(m.content_md) || `#${m.id}`;
    for (const mediaKey of extractReferencedMediaKeys([
      m.content_md,
      m.media_json,
      m.translations_json,
    ])) {
      allRecords.push({ mediaKey, kind: "moment", id: m.id, label });
      record(mediaKey, "moment", m.id, label);
    }
  }
  for (const c of (commentsRes?.results ?? []) as Array<{ id: number; content: string }>) {
    const label = compactExcerpt(c.content) || `#${c.id}`;
    for (const mediaKey of extractReferencedMediaKeys([c.content])) {
      allRecords.push({ mediaKey, kind: "comment", id: c.id, label });
      record(mediaKey, "comment", c.id, label);
    }
  }

  const lightRefs = await collectLightweightMediaRefs(rawDb);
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
