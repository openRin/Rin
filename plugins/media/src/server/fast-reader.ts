import {
  type FastBatchContributor,
  type FastD1Client,
  isMissingTableError,
} from "@openrin/blog-core/fast-reader";
import {
  buildMediaBlurHashLookup,
  buildMediaVariantsLookup,
  type MediaBlurHashLookup,
  type MediaVariantDTO,
  type MediaVariantPreset,
  type MediaVariantsLookup,
} from "@openrin/contracts/lite";
import { isMissingBlurhashColumnError } from "../lib/media-constants.ts";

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

export interface RawMediaBlurHashLookupRow {
  url: string;
  blurhash?: string | null;
  width?: number | null;
  height?: number | null;
}

export interface MediaLookupResult {
  variantsByUrl: MediaVariantsLookup;
  blurhashByUrl: MediaBlurHashLookup;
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

export function parseMediaBlurHashLookup(
  rows: ReadonlyArray<RawMediaBlurHashLookupRow>,
): MediaBlurHashLookup {
  if (rows.length === 0) return new Map();
  return buildMediaBlurHashLookup(
    rows.map((row) => ({
      url: row.url,
      blurhash: row.blurhash ?? null,
      width: row.width ?? null,
      height: row.height ?? null,
    })),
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

export function buildMediaBlurHashQueryStatements(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
  includeBlurhashColumn = true,
): D1PreparedStatement[] {
  const candidates = collectCandidateMediaUrls(urls);
  if (candidates.length === 0) return [];
  const CHUNK = 80;
  const cols = includeBlurhashColumn ? "url, blurhash, width, height" : "url, width, height";
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < candidates.length; i += CHUNK) {
    const chunk = candidates.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => "?").join(", ");
    stmts.push(
      session
        .prepare(`SELECT ${cols} FROM media_assets WHERE url IN (${placeholders})`)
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

export async function fetchMediaBlurHashesForUrls(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): Promise<MediaBlurHashLookup> {
  const candidates = collectCandidateMediaUrls(urls);
  if (candidates.length === 0) return new Map();

  const run = async (includeBlurhash: boolean) => {
    const stmts = buildMediaBlurHashQueryStatements(session, candidates, includeBlurhash);
    const results = stmts.length === 1 ? [await stmts[0]!.all()] : await session.batch(stmts);
    const rows: RawMediaBlurHashLookupRow[] = [];
    for (const res of results) {
      if (res.results) {
        rows.push(...(res.results as RawMediaBlurHashLookupRow[]));
      }
    }
    return parseMediaBlurHashLookup(rows);
  };

  try {
    return await run(true);
  } catch (err) {
    if (isMissingTableError(err)) return new Map();
    if (!isMissingBlurhashColumnError(err)) throw err;
    try {
      return await run(false);
    } catch (fallbackErr) {
      if (isMissingTableError(fallbackErr)) return new Map();
      throw fallbackErr;
    }
  }
}

export async function fetchMediaMetadataForUrls(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): Promise<MediaLookupResult> {
  const candidates = collectCandidateMediaUrls(urls);
  if (candidates.length === 0) {
    return { variantsByUrl: new Map(), blurhashByUrl: new Map() };
  }
  const variantStmts = buildMediaVariantsQueryStatements(session, candidates);
  const blurhashStmts = buildMediaBlurHashQueryStatements(session, candidates, true);
  try {
    const results = await session.batch([...variantStmts, ...blurhashStmts]);
    const variantRows: RawMediaVariantLookupRow[] = [];
    for (let i = 0; i < variantStmts.length; i += 1) {
      const res = results[i];
      if (res?.results) {
        variantRows.push(...(res.results as RawMediaVariantLookupRow[]));
      }
    }
    const blurRows: RawMediaBlurHashLookupRow[] = [];
    for (let i = variantStmts.length; i < results.length; i += 1) {
      const res = results[i];
      if (res?.results) {
        blurRows.push(...(res.results as RawMediaBlurHashLookupRow[]));
      }
    }
    return {
      variantsByUrl: parseMediaVariantsLookup(variantRows),
      blurhashByUrl: parseMediaBlurHashLookup(blurRows),
    };
  } catch (err) {
    if (isMissingBlurhashColumnError(err)) {
      const variantsByUrl = await fetchMediaVariantsForUrls(session, candidates);
      let blurhashByUrl: MediaBlurHashLookup = new Map();
      try {
        const fallbackStmts = buildMediaBlurHashQueryStatements(session, candidates, false);
        const results =
          fallbackStmts.length === 1
            ? [await fallbackStmts[0]!.all()]
            : await session.batch(fallbackStmts);
        const rows: RawMediaBlurHashLookupRow[] = [];
        for (const res of results) {
          if (res.results) rows.push(...(res.results as RawMediaBlurHashLookupRow[]));
        }
        blurhashByUrl = parseMediaBlurHashLookup(rows);
      } catch (fallbackErr) {
        if (!isMissingTableError(fallbackErr)) throw fallbackErr;
      }
      return { variantsByUrl, blurhashByUrl };
    }
    if (isMissingTableError(err)) {
      return { variantsByUrl: new Map(), blurhashByUrl: new Map() };
    }
    throw err;
  }
}

export const mediaEntriesBatchContributor: FastBatchContributor = {
  async afterBatch(session, ctx, state) {
    if (ctx.mediaUrls.length === 0) return;
    const { variantsByUrl, blurhashByUrl } = await fetchMediaMetadataForUrls(
      session,
      ctx.mediaUrls,
    );
    state.variantsByUrl = variantsByUrl;
    state.blurhashByUrl = blurhashByUrl;
  },
};

export const mediaEntryBatchContributor: FastBatchContributor = {
  async afterBatch(session, ctx, state) {
    const { variantsByUrl, blurhashByUrl } = await fetchMediaMetadataForUrls(
      session,
      ctx.mediaUrls,
    );
    state.variantsByUrl = variantsByUrl;
    state.blurhashByUrl = blurhashByUrl;
  },
};
