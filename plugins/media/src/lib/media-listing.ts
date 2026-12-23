import type {
  MediaAssetDTO,
  MediaCategory,
  MediaReferenceDTO,
  MediaReferenceKind,
} from "@openrin/contracts";
import { batchStatements, chunkArray, prepSql, sql, type TableRow } from "@openrin/db";
import type { RinEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import type { StoredStorageConfig } from "@openrin/server/settings-store";
import { encodeStorageKey } from "@openrin/server/storage";
import { createBackgroundJob, finishJob } from "@openrin/server/task-manager";
import { enqueueTask } from "@openrin/server/task-queue";
import { safeJsonParse } from "@openrin/server/utils";
import { toMediaVariantDto } from "./media-compress-job.ts";
import { isMissingBlurhashColumnError, toMediaDto } from "./media-constants.ts";
import {
  extractLiveRefsFromBatchResults,
  INDEXED_ONLY_REF_KINDS,
  type LiveLightweightMediaRef,
  runLiveRefBatchWithContributors,
} from "./media-live-refs.ts";

type PageOptions = { uploaderId?: number; limit?: number; offset?: number };
type MediaRow = Parameters<typeof toMediaDto>[0];
type SettingRow = Pick<TableRow<"site_settings">, "key" | "value_json">;

const INDEXED_KINDS_SQL = INDEXED_ONLY_REF_KINDS.map((kind) => `'${kind}'`).join(", ");
const CATEGORY_BY_KIND = new Map<MediaReferenceKind, MediaCategory>([
  ["entry", "entry"],
  ["moment", "entry"],
  ["site_avatar", "branding"],
  ["site_favicon", "branding"],
  ["site_footer", "branding"],
  ["user_avatar", "branding"],
  ["friend", "friend"],
  ["friends_notice", "friend"],
]);
const CATEGORY_ORDER: readonly MediaCategory[] = ["entry", "branding", "friend"];

async function readPage(rawDb: D1Database, { uploaderId, limit, offset }: PageOptions) {
  const filter = uploaderId === undefined ? sql`` : sql`WHERE uploader_id = ${uploaderId}`;
  const count = prepSql(rawDb, sql`SELECT COUNT(*) AS total FROM media_assets ${filter}`);
  const settings = rawDb.prepare(
    "SELECT key, value_json FROM site_settings WHERE key IN ('storage.s3', 'media.refs_indexed', 'media.refs_backfilling')",
  );
  const full = sql`width, height, blurhash,`;
  const dimensions = sql`width, height,`;
  const legacy = sql``;
  let columns = full;

  while (true) {
    try {
      const page = prepSql(
        rawDb,
        sql`
          SELECT id, key, url, mime_type, size_bytes, ${columns} storage_backend, uploader_id, created_at
          FROM media_assets ${filter} ORDER BY id DESC
          LIMIT ${limit ?? 200} OFFSET ${Math.max(0, offset ?? 0)}
        `,
      );
      const [assets, counts, config] = (await rawDb.batch([page, count, settings])) as [
        D1Result<MediaRow>,
        D1Result<{ total: number }>,
        D1Result<SettingRow>,
      ];
      const rows = assets?.results ?? [];
      const values = config?.results ?? [];
      return {
        rows,
        total: Number(counts?.results?.[0]?.total ?? rows.length),
        setting: (key: string) => values.find((row) => row.key === key)?.value_json,
        hasDimensions: columns !== legacy,
      };
    } catch (error) {
      if (columns === full && isMissingBlurhashColumnError(error)) {
        columns = dimensions;
      } else if (columns !== legacy && /no such column: width\b/.test(String(error))) {
        columns = legacy;
      } else {
        throw error;
      }
    }
  }
}

async function hasReferenceTable(rawDb: D1Database) {
  try {
    await rawDb.prepare("SELECT 1 FROM media_references LIMIT 1").first();
    return true;
  } catch (error) {
    if (/no such table: media_references\b/.test(String(error))) return false;
    throw error;
  }
}

async function scheduleBackfill(rawDb: D1Database, env?: RinEnv, startedAt?: string) {
  if (!env || !resolveTaskQueue(env)) return;
  if (Date.now() - Date.parse(startedAt ?? "") < 5 * 60_000) return;

  const nowIso = new Date().toISOString();
  const requestedId = crypto.randomUUID();
  // The task manager returns null on legacy databases without background_jobs.
  const job = await createBackgroundJob(rawDb, {
    id: requestedId,
    type: "media:backfill-refs",
    pluginId: "media",
    title: "adminMedia.taskBackfillRefs",
    permission: "site:manage",
    dedupeKey: "media:backfill-refs",
    total: 1,
    status: "queued",
    phase: "adminMedia.backfillStageLight",
    retryable: false,
    cacheScope: "none",
    meta: {
      reason: "adminMedia.taskBackfillRefsReason",
      summary: "adminMedia.taskBackfillRefsRunning",
      summaryParams: { scanned: 0, refs: 0 },
    },
    supersedeActive: false,
  });
  if (job && job.id !== requestedId) return;

  try {
    await rawDb
      .prepare(
        "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES ('media.refs_backfilling', ?, 0, ?)",
      )
      .bind(nowIso, nowIso)
      .run()
      .catch((error: unknown) => {
        // The throttle timestamp is optional on older settings schemas.
        if (!/no column named (is_public|updated_at)\b/.test(String(error))) throw error;
      });
    await enqueueTask(env, {
      type: "media:backfill-refs",
      data: { stage: "light", offset: 0, scannedRecords: 0, indexedRefs: 0 },
      ...(job ? { _job: { id: job.id, generation: job.generation, managed: true } } : {}),
    });
  } catch (error) {
    // Release the deduplication lock so a future request can retry backfill.
    if (job) {
      const message = error instanceof Error ? error.message : String(error);
      await finishJob(rawDb, job.id, "failed", { error: message }).catch((cleanupError) => {
        console.warn("[media] Failed to mark backfill job as failed", cleanupError);
      });
    }
    throw error;
  }
}

function indexAssetKeys(rows: readonly MediaRow[]) {
  const assetsByKey = new Map<string, Set<number>>();
  for (const [index, row] of rows.entries()) {
    for (const key of [row.key, row.url, `/blob/${encodeStorageKey(row.key)}`]) {
      if (!key) continue;
      const indexes = assetsByKey.get(key) ?? new Set<number>();
      indexes.add(index);
      assetsByKey.set(key, indexes);
    }
  }
  return assetsByKey;
}

async function loadDetails(
  rawDb: D1Database,
  rows: readonly MediaRow[],
  hasDimensions: boolean,
  useIndex: boolean,
) {
  let includeVariants = hasDimensions;
  let indexedLookup = useIndex;
  const assetsByKey = indexAssetKeys(indexedLookup ? rows : []);
  const ids = includeVariants ? rows.map((row) => row.id) : [];
  const selectChunks = (
    values: readonly (number | string)[],
    query: (placeholders: string) => string,
  ) =>
    chunkArray(values, 80).map((chunk) => {
      const placeholders = sql.in(chunk);
      return rawDb.prepare(query(placeholders.text)).bind(...placeholders.params);
    });
  const makeVariants = () =>
    selectChunks(
      ids,
      (chunk) => `
        SELECT id, asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at
        FROM media_variants WHERE asset_id IN ${chunk}
      `,
    );
  const makeRefs = () =>
    selectChunks(
      [...assetsByKey.keys()],
      (chunk) => `
        SELECT media_key AS mediaKey, ref_kind AS kind, ref_id AS id, ref_label AS label
        FROM media_references WHERE media_key IN ${chunk} AND ref_kind IN (${INDEXED_KINDS_SQL})
      `,
    );

  let results: D1Result<unknown>[] = [];
  let coreOffset = 0;
  let contributorRefs: LiveLightweightMediaRef[] = [];
  let refCount = 0;
  while (true) {
    const variants = includeVariants ? makeVariants() : [];
    const refs = indexedLookup ? makeRefs() : [];
    refCount = refs.length;
    try {
      if (refs.length) {
        ({ results, coreOffset, contributorRefs } = await runLiveRefBatchWithContributors(rawDb, [
          ...variants,
          ...refs,
        ]));
      } else {
        results = await batchStatements(rawDb, variants, 50);
        coreOffset = variants.length;
        contributorRefs = [];
      }
      break;
    } catch (error) {
      const message = String(error);
      if (includeVariants && /no such table: media_variants\b/.test(message)) {
        includeVariants = false;
      } else if (indexedLookup && /no such table: media_references\b/.test(message)) {
        // Stale media.refs_indexed flag without table: fall back to legacy scan.
        indexedLookup = false;
      } else {
        throw error;
      }
    }
  }

  // The prefix contains variants (when available), then indexed references.
  const refStart = coreOffset - refCount;
  const variantRows = results.slice(0, refStart).flatMap((result) => result.results ?? []);
  const variantsByAsset = Map.groupBy(
    variantRows as TableRow<"media_variants">[],
    (row) => row.asset_id,
  );
  const refsByAsset: MediaReferenceDTO[][] = rows.map(() => []);
  if (refCount) {
    const seen = rows.map(() => new Set<string>());
    const record = ({ mediaKey, kind, id, label }: LiveLightweightMediaRef) => {
      const dedupeKey = `${kind}:${id}:${label}`;
      for (const index of assetsByKey.get(mediaKey) ?? []) {
        if (seen[index]!.has(dedupeKey)) continue;
        seen[index]!.add(dedupeKey);
        refsByAsset[index]!.push({ kind, ...(id > 0 ? { id } : {}), label });
      }
    };
    for (const result of results.slice(refStart, coreOffset)) {
      const indexed = (result.results ?? []) as LiveLightweightMediaRef[];
      indexed.forEach(record);
    }
    extractLiveRefsFromBatchResults(results[coreOffset], results[coreOffset + 1]).forEach(record);
    contributorRefs.forEach(record);
  }
  return { refsByAsset, variantsByAsset, usedIndex: indexedLookup };
}

export async function listMediaWithReferenceCounts(
  rawDb: D1Database,
  options: PageOptions = {},
): Promise<MediaAssetDTO[]> {
  const { items } = await listMediaWithReferenceCountsAndS3(rawDb, options);
  return items;
}

export async function listMediaWithReferenceCountsAndS3(
  rawDb: D1Database,
  options: PageOptions & { env?: RinEnv } = {},
): Promise<{ items: MediaAssetDTO[]; total: number; s3Cfg: StoredStorageConfig | null }> {
  const { rows, total, setting, hasDimensions } = await readPage(rawDb, options);
  const s3Cfg = safeJsonParse<StoredStorageConfig | null>(setting("storage.s3"), null);
  if (!rows.length) return { items: [], total, s3Cfg };

  const indexed = ["true", "1"].includes(setting("media.refs_indexed") ?? "");
  const hasRefTable = indexed || (await hasReferenceTable(rawDb));
  const useIndex = indexed || (hasRefTable && total > 20);
  if (!indexed && useIndex) {
    await scheduleBackfill(rawDb, options.env, setting("media.refs_backfilling"));
  }

  const { refsByAsset, variantsByAsset, usedIndex } = await loadDetails(
    rawDb,
    rows,
    hasDimensions,
    useIndex,
  );
  if (!usedIndex) {
    const { scanLegacyMediaReferences } = await import("./media-listing-legacy.ts");
    await scanLegacyMediaReferences(
      rawDb,
      rows,
      refsByAsset,
      hasRefTable && usedIndex === useIndex,
    );
  }

  const items = rows.map((row, index) => {
    const references = refsByAsset[index]!;
    const categories = new Set(references.map((ref) => CATEGORY_BY_KIND.get(ref.kind)));
    const variants = variantsByAsset.get(row.id) ?? [];
    return {
      ...toMediaDto(row),
      referenceCount: references.length,
      references,
      categories: CATEGORY_ORDER.filter((category) => categories.has(category)),
      variants: variants.sort((a, b) => a.width - b.width).map(toMediaVariantDto),
    };
  });
  return { items, total, s3Cfg };
}
