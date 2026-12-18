import {
  type FastBatchContributor,
  type FastD1Client,
  isMissingTableError,
} from "@openrin/blog-core/fast-reader";
import {
  buildMediaVariantsLookup,
  type MediaVariantDTO,
  type MediaVariantPreset,
  type MediaVariantsLookup,
} from "@openrin/contracts/lite";

export interface RawMediaVariantLookupRow {
  asset_url: string;
  id: number;
  asset_id: number;
  preset: string;
  width: number;
  height: number;
  key: string;
  url: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export function collectCandidateMediaUrls(urls: Iterable<string | null | undefined>): string[] {
  const candidates = new Set<string>();
  for (const raw of urls) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    candidates.add(trimmed);
    const qIdx = trimmed.indexOf("?");
    const hIdx = trimmed.indexOf("#");
    const cut = qIdx === -1 ? hIdx : hIdx === -1 ? qIdx : Math.min(qIdx, hIdx);
    const withoutQuery = cut === -1 ? trimmed : trimmed.slice(0, cut);
    if (withoutQuery) {
      candidates.add(withoutQuery);
      const blobIdx = withoutQuery.indexOf("/blob/");
      if (blobIdx >= 0) {
        candidates.add(withoutQuery.slice(blobIdx));
      }
    }
  }
  return [...candidates];
}

export function parseMediaVariantsLookup(
  rows: ReadonlyArray<RawMediaVariantLookupRow>,
): MediaVariantsLookup {
  if (rows.length === 0) return new Map();
  const grouped = new Map<string, MediaVariantDTO[]>();
  for (const row of rows) {
    const list = grouped.get(row.asset_url) ?? [];
    list.push({
      id: row.id,
      assetId: row.asset_id,
      preset: row.preset as MediaVariantPreset,
      width: Number(row.width),
      height: Number(row.height),
      key: row.key,
      url: row.url,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
      createdAt: row.created_at,
    });
    grouped.set(row.asset_url, list);
  }
  return buildMediaVariantsLookup(
    Array.from(grouped.entries(), ([url, variants]) => ({ url, variants })),
  );
}

export function buildMediaVariantsQueryStatements(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): D1PreparedStatement[] {
  const candidates = collectCandidateMediaUrls(urls);
  if (candidates.length === 0) return [];
  const CHUNK = 80;
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < candidates.length; i += CHUNK) {
    const chunk = candidates.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    stmts.push(
      session
        .prepare(
          `SELECT a.url AS asset_url, v.id, v.asset_id, v.preset, v.width, v.height, v.key, v.url, v.mime_type, v.size_bytes, v.created_at FROM media_variants v INNER JOIN media_assets a ON a.id = v.asset_id WHERE a.url IN (${placeholders}) ORDER BY v.width ASC`,
        )
        .bind(...chunk),
    );
  }
  return stmts;
}

export async function fetchMediaVariantsForUrls(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): Promise<MediaVariantsLookup> {
  const stmts = buildMediaVariantsQueryStatements(session, urls);
  if (stmts.length === 0) return new Map();

  try {
    const results = stmts.length === 1 ? [await stmts[0]!.all()] : await session.batch(stmts);
    const rows: RawMediaVariantLookupRow[] = [];
    for (const res of results) {
      if (res.results) {
        rows.push(...(res.results as RawMediaVariantLookupRow[]));
      }
    }
    return parseMediaVariantsLookup(rows);
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    return new Map();
  }
}

export const mediaEntriesBatchContributor: FastBatchContributor = {
  buildStatements(session, ctx) {
    return buildMediaVariantsQueryStatements(session, ctx.mediaUrls ?? []);
  },
  parseResults(results, offset, state, _variants, stmtCount = 0) {
    const rows: RawMediaVariantLookupRow[] = [];
    for (let i = 0; i < stmtCount; i++) {
      const res = results[offset + i];
      if (res?.results) {
        rows.push(...(res.results as RawMediaVariantLookupRow[]));
      }
    }
    state.variantsByUrl = parseMediaVariantsLookup(rows);
    return stmtCount;
  },
};

export const mediaEntryBatchContributor: FastBatchContributor = {
  async afterBatch(session, ctx, state) {
    state.variantsByUrl = await fetchMediaVariantsForUrls(session, ctx.mediaUrls);
  },
};
