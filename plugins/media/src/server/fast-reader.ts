import {
  type FastBatchContributor,
  type FastD1Client,
  isMissingTableError,
} from "@openrin/blog-core/fast-reader";
import {
  buildMediaBlurHashLookup,
  buildMediaVariantsLookup,
  extractOriginalBlobFromVariantPath,
  type MediaBlurHashLookup,
  type MediaVariantDTO,
  type MediaVariantPreset,
  type MediaVariantsLookup,
} from "@openrin/contracts/lite";
import { isMissingBlurhashColumnError } from "../lib/media-constants.ts";
import { traceMediaLookup } from "../provenance.ts";

interface RawMediaBlurHashLookupRow {
  asset_id?: number;
  url: string;
  blurhash?: string | null;
  width?: number | null;
  height?: number | null;
}

interface RawMediaUrlMetadataRow {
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
        const parentBlobPath = extractOriginalBlobFromVariantPath(blobPath);
        if (parentBlobPath) {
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

function parseUnifiedMediaMetadata(rows: ReadonlyArray<RawMediaUrlMetadataRow>): MediaLookupResult {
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

function parseMediaBlurHashLookup(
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
  candidates: string[],
  sqlForCount: (count: number) => string,
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < candidates.length; i += QUERY_CHUNK_SIZE) {
    const chunk = candidates.slice(i, i + QUERY_CHUNK_SIZE);
    stmts.push(session.prepare(sqlForCount(chunk.length)).bind(...chunk));
  }
  return stmts;
}

async function runAndCollectRows<T extends { asset_id?: number | null }>(
  session: FastD1Client,
  stmts: D1PreparedStatement[],
): Promise<T[]> {
  if (stmts.length === 0) return [];
  const record = traceMediaLookup(session);
  const results = stmts.length === 1 ? [await stmts[0]!.all()] : await session.batch(stmts);
  const rows: T[] = [];
  for (const res of results) {
    if (res.results) rows.push(...(res.results as T[]));
  }
  record(rows);
  return rows;
}

export function mediaMetadataSql(count: number, includeBlurhash = true) {
  const placeholders = Array(count).fill("?").join(", ");
  return `SELECT a.id AS asset_id, a.url AS asset_url, ${includeBlurhash ? "a.blurhash" : "NULL"} AS blurhash,
      a.width AS asset_width, a.height AS asset_height, v.id AS variant_id, v.preset,
      v.width AS variant_width, v.height AS variant_height, v.key AS variant_key,
      v.url AS variant_url, v.mime_type AS variant_mime_type, v.size_bytes AS variant_size_bytes,
      v.created_at AS variant_created_at
      FROM media_assets a LEFT JOIN media_variants v ON v.asset_id = a.id
      WHERE a.url IN (${placeholders})`;
}

export async function fetchMediaVariantsForUrls(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): Promise<MediaVariantsLookup> {
  return (await fetchMediaMetadataForUrls(session, urls)).variantsByUrl;
}

export async function fetchMediaBlurHashesForUrls(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): Promise<MediaBlurHashLookup> {
  const candidates = collectCandidateMediaUrls(urls);
  if (candidates.length === 0) return new Map();

  const run = async (blurhash: boolean) => {
    const stmts = buildChunkedUrlStatements(
      session,
      candidates,
      (count) =>
        `SELECT id AS asset_id, url, ${blurhash ? "blurhash" : "NULL"} AS blurhash, width, height
       FROM media_assets WHERE url IN (${Array(count).fill("?").join(", ")})`,
    );
    return parseMediaBlurHashLookup(
      await runAndCollectRows<RawMediaBlurHashLookupRow>(session, stmts),
    );
  };
  try {
    return await run(true);
  } catch (err) {
    if (isMissingBlurhashColumnError(err)) return run(false);
    if (isMissingTableError(err)) return new Map();
    throw err;
  }
}

export async function fetchMediaMetadataForUrls(
  session: FastD1Client,
  urls: Iterable<string | null | undefined>,
): Promise<MediaLookupResult> {
  const candidates = collectCandidateMediaUrls(urls);
  const load = async (blurhash: boolean) => {
    const stmts = buildChunkedUrlStatements(session, candidates, (n) =>
      mediaMetadataSql(n, blurhash),
    );
    return parseUnifiedMediaMetadata(
      await runAndCollectRows<RawMediaUrlMetadataRow>(session, stmts),
    );
  };
  try {
    return await load(true);
  } catch (err) {
    if (isMissingBlurhashColumnError(err)) return load(false);
    if (!isMissingTableError(err)) throw err;
    return {
      variantsByUrl: new Map(),
      blurhashByUrl: await fetchMediaBlurHashesForUrls(session, candidates),
    };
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
