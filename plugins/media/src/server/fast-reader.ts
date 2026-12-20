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

export interface RawMediaUrlMetadataRow {
  asset_url: string;
  blurhash?: string | null;
  asset_width?: number | null;
  asset_height?: number | null;
  variant_id?: number | null;
  asset_id?: number | null;
  preset?: string | null;
  variant_width?: number | null;
  variant_height?: number | null;
  variant_key?: string | null;
  variant_url?: string | null;
  variant_mime_type?: string | null;
  variant_size_bytes?: number | null;
  variant_created_at?: string | null;
}

export interface MediaLookupResult {
  variantsByUrl: MediaVariantsLookup;
  blurhashByUrl: MediaBlurHashLookup;
}

function isMissingMediaViewError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table:\s*(?:main\.)?v_media_url_metadata/i.test(msg);
}

const BLOB_VARIANT_PATH_RE =
  /^\/blob\/_variants\/(.+)\/(?:xs|sm|md|lg|xl|thumb|original)\.[a-z0-9]+$/i;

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
        const blobPath = withoutQuery.slice(blobIdx);
        candidates.add(blobPath);
        const variantMatch = blobPath.match(BLOB_VARIANT_PATH_RE);
        if (variantMatch?.[1]) {
          const parentBlobPath = `/blob/${variantMatch[1]}`;
          candidates.add(parentBlobPath);
          if (blobIdx > 0) {
            candidates.add(`${withoutQuery.slice(0, blobIdx)}${parentBlobPath}`);
          }
        }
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
  for (const list of grouped.values()) {
    if (list.length > 1) list.sort((a, b) => a.width - b.width);
  }
  return buildMediaVariantsLookup(
    Array.from(grouped.entries(), ([url, variants]) => ({ url, variants })),
  );
}

export function parseUnifiedMediaMetadata(
  rows: ReadonlyArray<RawMediaUrlMetadataRow>,
): MediaLookupResult {
  if (rows.length === 0) return { variantsByUrl: new Map(), blurhashByUrl: new Map() };
  const groupedVariants = new Map<string, MediaVariantDTO[]>();
  const metaByUrl = new Map<string, RawMediaBlurHashLookupRow>();

  for (const row of rows) {
    if (!metaByUrl.has(row.asset_url)) {
      metaByUrl.set(row.asset_url, {
        url: row.asset_url,
        blurhash: row.blurhash ?? null,
        width: row.asset_width ?? null,
        height: row.asset_height ?? null,
      });
    }
    if (row.variant_id != null && row.asset_id != null && row.variant_key && row.variant_url) {
      const list = groupedVariants.get(row.asset_url) ?? [];
      list.push({
        id: row.variant_id,
        assetId: row.asset_id,
        preset: (row.preset ?? "") as MediaVariantPreset,
        width: Number(row.variant_width ?? 0),
        height: Number(row.variant_height ?? 0),
        key: row.variant_key,
        url: row.variant_url,
        mimeType: row.variant_mime_type ?? "image/webp",
        sizeBytes: Number(row.variant_size_bytes ?? 0),
        createdAt: row.variant_created_at ?? "",
      });
      groupedVariants.set(row.asset_url, list);
    }
  }

  for (const list of groupedVariants.values()) {
    if (list.length > 1) list.sort((a, b) => a.width - b.width);
  }

  return {
    variantsByUrl:
      groupedVariants.size === 0
        ? new Map()
        : buildMediaVariantsLookup(
            Array.from(groupedVariants.entries(), ([url, variants]) => ({ url, variants })),
          ),
    blurhashByUrl: parseMediaBlurHashLookup([...metaByUrl.values()]),
  };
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

const QUERY_CHUNK_SIZE = 80;

function buildChunkedUrlStatements(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
  sqlForPlaceholders: (placeholders: string) => string,
): D1PreparedStatement[] {
  const candidates = collectCandidateMediaUrls(urls);
  if (candidates.length === 0) return [];
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < candidates.length; i += QUERY_CHUNK_SIZE) {
    const chunk = candidates.slice(i, i + QUERY_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    stmts.push(session.prepare(sqlForPlaceholders(placeholders)).bind(...chunk));
  }
  return stmts;
}

async function runAndCollectRows<T>(
  session: FastD1Client,
  stmts: D1PreparedStatement[],
): Promise<T[]> {
  if (stmts.length === 0) return [];
  const results = stmts.length === 1 ? [await stmts[0]!.all()] : await session.batch(stmts);
  const rows: T[] = [];
  for (const res of results) {
    if (res.results) rows.push(...(res.results as T[]));
  }
  return rows;
}

export function buildMediaVariantsQueryStatements(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): D1PreparedStatement[] {
  return buildChunkedUrlStatements(
    session,
    urls,
    (placeholders) =>
      `SELECT a.url AS asset_url, v.id, v.asset_id, v.preset, v.width, v.height, v.key, v.url, v.mime_type, v.size_bytes, v.created_at FROM media_variants v INNER JOIN media_assets a ON a.id = v.asset_id WHERE a.url IN (${placeholders})`,
  );
}

export function buildMediaUrlMetadataQueryStatements(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): D1PreparedStatement[] {
  return buildChunkedUrlStatements(
    session,
    urls,
    (placeholders) =>
      `SELECT asset_url, blurhash, asset_width, asset_height, variant_id, asset_id, preset, variant_width, variant_height, variant_key, variant_url, variant_mime_type, variant_size_bytes, variant_created_at FROM v_media_url_metadata WHERE asset_url IN (${placeholders})`,
  );
}

export function buildMediaBlurHashQueryStatements(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
  includeBlurhashColumn = true,
): D1PreparedStatement[] {
  const cols = includeBlurhashColumn ? "url, blurhash, width, height" : "url, width, height";
  return buildChunkedUrlStatements(
    session,
    urls,
    (placeholders) => `SELECT ${cols} FROM media_assets WHERE url IN (${placeholders})`,
  );
}

export async function fetchMediaVariantsForUrls(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): Promise<MediaVariantsLookup> {
  const stmts = buildMediaVariantsQueryStatements(session, urls);
  if (stmts.length === 0) return new Map();

  try {
    return parseMediaVariantsLookup(
      await runAndCollectRows<RawMediaVariantLookupRow>(session, stmts),
    );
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

  const run = async (includeBlurhash: boolean) =>
    parseMediaBlurHashLookup(
      await runAndCollectRows<RawMediaBlurHashLookupRow>(
        session,
        buildMediaBlurHashQueryStatements(session, candidates, includeBlurhash),
      ),
    );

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

async function fetchMediaMetadataLegacy(
  session: FastD1Client,
  candidates: readonly string[],
): Promise<MediaLookupResult> {
  const variantStmts = buildMediaVariantsQueryStatements(session, candidates);
  const blurhashStmts = buildMediaBlurHashQueryStatements(session, candidates, true);
  try {
    const results = await session.batch([...variantStmts, ...blurhashStmts]);
    const collectSlice = <T>(start: number, end: number): T[] => {
      const rows: T[] = [];
      for (let i = start; i < end; i += 1) {
        const res = results[i];
        if (res?.results) rows.push(...(res.results as T[]));
      }
      return rows;
    };
    return {
      variantsByUrl: parseMediaVariantsLookup(
        collectSlice<RawMediaVariantLookupRow>(0, variantStmts.length),
      ),
      blurhashByUrl: parseMediaBlurHashLookup(
        collectSlice<RawMediaBlurHashLookupRow>(variantStmts.length, results.length),
      ),
    };
  } catch (err) {
    if (isMissingBlurhashColumnError(err)) {
      const variantsByUrl = await fetchMediaVariantsForUrls(session, candidates);
      let blurhashByUrl: MediaBlurHashLookup = new Map();
      try {
        blurhashByUrl = parseMediaBlurHashLookup(
          await runAndCollectRows<RawMediaBlurHashLookupRow>(
            session,
            buildMediaBlurHashQueryStatements(session, candidates, false),
          ),
        );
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

export async function fetchMediaMetadataForUrls(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): Promise<MediaLookupResult> {
  const candidates = collectCandidateMediaUrls(urls);
  if (candidates.length === 0) {
    return { variantsByUrl: new Map(), blurhashByUrl: new Map() };
  }
  const unifiedStmts = buildMediaUrlMetadataQueryStatements(session, candidates);
  try {
    return parseUnifiedMediaMetadata(
      await runAndCollectRows<RawMediaUrlMetadataRow>(session, unifiedStmts),
    );
  } catch (err) {
    if (isMissingMediaViewError(err) || isMissingBlurhashColumnError(err)) {
      return fetchMediaMetadataLegacy(session, candidates);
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
