import {
  type BatchMediaCompressJobStatus,
  type BatchMediaCompressMode,
  buildR2CacheControl,
  buildVariantStorageKey,
  isCompressibleImageMime,
  MEDIA_VARIANT_PRESETS,
  type MediaVariantDTO,
  type MediaVariantPreset,
  MIN_THUMBNAIL_SOURCE_WIDTH,
  normalizeR2CacheConfig,
  selectTargetPresetsForDimensions,
} from "@openrin/contracts";
import { prepareCacheEpochBumpStatement, readSetting, SETTING_KEYS } from "@openrin/core";
import type { TableRow } from "@openrin/db";
import { resolveImagesBinding, resolveR2Bucket } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import { isGenericBinaryMime, sniffImageMimeFromBytes } from "./image-mime.ts";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "./settings-store.ts";
import {
  DEFAULT_MEDIA_CACHE_CONTROL,
  deleteStorageObject,
  fetchS3Object,
  putStorageObject,
} from "./storage.ts";

export interface IncomingMediaVariant {
  preset: MediaVariantPreset;
  width: number;
  height: number;
  bytes: Uint8Array;
  mimeType?: string;
}

export function toMediaVariantDto(row: TableRow<"media_variants">): MediaVariantDTO {
  return {
    id: row.id,
    assetId: row.asset_id,
    preset: row.preset as MediaVariantPreset,
    width: row.width,
    height: row.height,
    key: row.key,
    url: row.url,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    createdAt: row.created_at,
  };
}

export const ACTIVE_COMPRESS_JOB_STALE_MS = 10 * 60 * 1000;
export const ACTIVE_COMPRESS_JOB_STALE_MS_ASYNC = 90 * 1000;

export function isBatchMediaCompressJobActive(
  job: BatchMediaCompressJobStatus | null,
  nowMs = Date.now(),
): boolean {
  if (job?.status !== "running") return false;
  const threshold =
    job.mode === "queue" ? ACTIVE_COMPRESS_JOB_STALE_MS : ACTIVE_COMPRESS_JOB_STALE_MS_ASYNC;
  const updatedMs = Date.parse(job.updatedAt || job.startedAt || "");
  return Number.isFinite(updatedMs) && nowMs - updatedMs < threshold;
}

export async function readBatchMediaCompressJob(
  db: D1Database,
): Promise<BatchMediaCompressJobStatus | null> {
  const job = await readSetting<BatchMediaCompressJobStatus | null>(
    db,
    SETTING_KEYS.MEDIA_COMPRESS_JOB,
    null,
  );
  if (!job || typeof job.id !== "string") return null;
  if (job.status === "running" && !isBatchMediaCompressJobActive(job)) {
    const stalled: BatchMediaCompressJobStatus = {
      ...job,
      status: "failed",
      finishedAt: job.finishedAt ?? job.updatedAt,
      lastError: job.lastError || "Task interrupted before completion",
    };
    await db
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) " +
          "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
      )
      .bind(SETTING_KEYS.MEDIA_COMPRESS_JOB, JSON.stringify(stalled), stalled.updatedAt)
      .run()
      .catch(() => {});
    return stalled;
  }
  return job;
}

export async function startBatchMediaCompressJob(
  db: D1Database,
  id: string,
  mode: BatchMediaCompressMode,
  total: number,
): Promise<BatchMediaCompressJobStatus> {
  const nowIso = new Date().toISOString();
  const job: BatchMediaCompressJobStatus = {
    id,
    mode,
    status: "running",
    total,
    completed: 0,
    skipped: 0,
    failed: 0,
    generatedVariants: 0,
    savedBytes: 0,
    startedAt: nowIso,
    updatedAt: nowIso,
    finishedAt: null,
  };
  await db
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) " +
        "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(SETTING_KEYS.MEDIA_COMPRESS_JOB, JSON.stringify(job), nowIso)
    .run();
  return job;
}

export async function recordCompressOutcome(
  db: D1Database,
  jobId: string,
  outcome: "completed" | "skipped" | "failed",
  stats?: { generatedVariants?: number; savedBytes?: number; errorMessage?: string },
): Promise<void> {
  const nowIso = new Date().toISOString();
  const cInc = outcome === "completed" ? 1 : 0;
  const sInc = outcome === "skipped" ? 1 : 0;
  const fInc = outcome === "failed" ? 1 : 0;
  const vInc = Math.max(0, Math.round(stats?.generatedVariants ?? 0));
  const bInc = Math.max(0, Math.round(stats?.savedBytes ?? 0));

  await db
    .prepare(
      "UPDATE site_settings SET value_json = json_set(value_json, " +
        "'$.completed', json_extract(value_json, '$.completed') + ?, " +
        "'$.skipped', json_extract(value_json, '$.skipped') + ?, " +
        "'$.failed', json_extract(value_json, '$.failed') + ?, " +
        "'$.generatedVariants', json_extract(value_json, '$.generatedVariants') + ?, " +
        "'$.savedBytes', json_extract(value_json, '$.savedBytes') + ?, " +
        "'$.updatedAt', ?, " +
        "'$.status', CASE WHEN (json_extract(value_json, '$.completed') + ? + json_extract(value_json, '$.skipped') + ? + json_extract(value_json, '$.failed') + ?) >= json_extract(value_json, '$.total') " +
        "THEN CASE WHEN (json_extract(value_json, '$.failed') + ?) > 0 AND (json_extract(value_json, '$.completed') + ?) = 0 THEN 'failed' ELSE 'completed' END " +
        "ELSE json_extract(value_json, '$.status') END, " +
        "'$.finishedAt', CASE WHEN (json_extract(value_json, '$.completed') + ? + json_extract(value_json, '$.skipped') + ? + json_extract(value_json, '$.failed') + ?) >= json_extract(value_json, '$.total') " +
        "THEN ? ELSE json_extract(value_json, '$.finishedAt') END" +
        (stats?.errorMessage ? ", '$.lastError', ?" : "") +
        "), updated_at = ? WHERE key = ? AND json_extract(value_json, '$.id') = ?",
    )
    .bind(
      cInc,
      sInc,
      fInc,
      vInc,
      bInc,
      nowIso,
      cInc,
      sInc,
      fInc,
      fInc,
      cInc,
      cInc,
      sInc,
      fInc,
      nowIso,
      ...(stats?.errorMessage ? [stats.errorMessage] : []),
      nowIso,
      SETTING_KEYS.MEDIA_COMPRESS_JOB,
      jobId,
    )
    .run();
}

export async function storeMediaVariants(
  env: RinEnv,
  db: D1Database,
  asset: { id: number; key: string; storage_backend?: string },
  incomingVariants: readonly IncomingMediaVariant[],
  opts?: {
    s3Cfg?: StoredStorageConfig | null;
    sourceWidth?: number;
    sourceHeight?: number;
    detectedMimeType?: string;
  },
): Promise<MediaVariantDTO[]> {
  if (
    incomingVariants.length === 0 &&
    !(opts?.sourceWidth && opts?.sourceHeight) &&
    !opts?.detectedMimeType
  ) {
    return [];
  }

  const needsS3Lookup = incomingVariants.length > 0 && opts?.s3Cfg === undefined;
  let resolvedS3Cfg: StoredStorageConfig | null = opts?.s3Cfg ?? null;
  if (needsS3Lookup) {
    const [assetRes, s3Res] = await db.batch([
      db.prepare("SELECT id FROM media_assets WHERE id = ? LIMIT 1").bind(asset.id),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3),
    ]);
    if (!assetRes?.results?.[0]) {
      return [];
    }
    const rawS3 = (s3Res?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    if (rawS3) {
      try {
        resolvedS3Cfg = JSON.parse(rawS3) as StoredStorageConfig | null;
      } catch {
        resolvedS3Cfg = DEFAULT_STORAGE_S3;
      }
    } else {
      resolvedS3Cfg = DEFAULT_STORAGE_S3;
    }
  } else {
    const assetRow = await db
      .prepare("SELECT id FROM media_assets WHERE id = ? LIMIT 1")
      .bind(asset.id)
      .first<{ id: number }>();
    if (!assetRow) {
      return [];
    }
  }

  const nowIso = new Date().toISOString();
  let uploadedRows: Array<{
    preset: MediaVariantPreset;
    width: number;
    height: number;
    key: string;
    url: string;
    mimeType: string;
    sizeBytes: number;
    backend: "r2" | "s3";
  }> = [];

  if (incomingVariants.length > 0) {
    const rawR2Cache = await readSetting<unknown>(db, SETTING_KEYS.R2_CACHE_CONFIG, null).catch(
      () => null,
    );
    const mediaCacheControl = buildR2CacheControl(
      normalizeR2CacheConfig(rawR2Cache).media,
      DEFAULT_MEDIA_CACHE_CONTROL,
    );
    uploadedRows = await Promise.all(
      incomingVariants.map(async (variant) => {
        const mimeType = variant.mimeType || "image/webp";
        const variantKey = buildVariantStorageKey(asset.key, variant.preset);
        const { url, backend } = await putStorageObject(
          env,
          resolvedS3Cfg,
          variantKey,
          variant.bytes,
          mimeType,
          mediaCacheControl,
        );

        return {
          preset: variant.preset,
          width: Math.max(1, Math.round(variant.width)),
          height: Math.max(1, Math.round(variant.height)),
          key: variantKey,
          url,
          mimeType,
          sizeBytes: variant.bytes.byteLength,
          backend,
        };
      }),
    );
  }

  const stmts: D1PreparedStatement[] = uploadedRows.map((row) =>
    db
      .prepare(
        "INSERT INTO media_variants (asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT (asset_id, preset) DO UPDATE SET " +
          "width = excluded.width, height = excluded.height, key = excluded.key, url = excluded.url, " +
          "mime_type = excluded.mime_type, size_bytes = excluded.size_bytes, created_at = excluded.created_at " +
          "RETURNING *",
      )
      .bind(
        asset.id,
        row.preset,
        row.width,
        row.height,
        row.key,
        row.url,
        row.mimeType,
        row.sizeBytes,
        nowIso,
      ),
  );

  if (opts?.sourceWidth && opts.sourceWidth > 0 && opts.sourceHeight && opts.sourceHeight > 0) {
    stmts.push(
      db
        .prepare("UPDATE media_assets SET width = ?, height = ? WHERE id = ?")
        .bind(Math.round(opts.sourceWidth), Math.round(opts.sourceHeight), asset.id),
    );
  }

  if (opts?.detectedMimeType) {
    stmts.push(
      db
        .prepare("UPDATE media_assets SET mime_type = ? WHERE id = ?")
        .bind(opts.detectedMimeType, asset.id),
    );
  }

  if (uploadedRows.length > 0) {
    stmts.push(prepareCacheEpochBumpStatement(db, nowIso));
  }

  let results: D1Result<unknown>[];
  try {
    results = await db.batch(stmts);
  } catch (err) {
    if (uploadedRows.length > 0) {
      await Promise.all(
        uploadedRows.map((row) => deleteStorageObject(env, resolvedS3Cfg, row.key, row.backend)),
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("FOREIGN KEY constraint failed")) {
      return [];
    }
    throw err;
  }
  const dtos: MediaVariantDTO[] = [];
  for (let i = 0; i < uploadedRows.length; i += 1) {
    const row = results[i]?.results?.[0] as TableRow<"media_variants"> | undefined;
    if (row) {
      dtos.push(toMediaVariantDto(row));
    }
  }
  return dtos.sort((a, b) => a.width - b.width);
}

export async function compressAssetWithImagesBinding(
  env: RinEnv,
  db: D1Database,
  assetId: number,
  opts?: { overwrite?: boolean; jobId?: string; skipFailureRecord?: boolean },
): Promise<{
  ok: boolean;
  skipped?: boolean;
  generatedVariants: number;
  savedBytes: number;
}> {
  try {
    const [assetRes, s3Res, existingRes] = await db.batch([
      db.prepare("SELECT * FROM media_assets WHERE id = ? LIMIT 1").bind(assetId),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3),
      db.prepare("SELECT COUNT(*) AS cnt FROM media_variants WHERE asset_id = ?").bind(assetId),
    ]);

    const asset = assetRes?.results?.[0] as TableRow<"media_assets"> | undefined;
    const existingCount = Number(
      (existingRes?.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0,
    );
    const isGenericAsset = asset ? isGenericBinaryMime(asset.mime_type) : false;
    if (
      !asset ||
      (!isCompressibleImageMime(asset.mime_type, { allowAnimated: true }) && !isGenericAsset) ||
      (!opts?.overwrite &&
        (existingCount > 0 ||
          (typeof asset.width === "number" &&
            asset.width > 0 &&
            asset.width <= MIN_THUMBNAIL_SOURCE_WIDTH)))
    ) {
      if (opts?.jobId) {
        await recordCompressOutcome(db, opts.jobId, "skipped");
      }
      return { ok: true, skipped: true, generatedVariants: 0, savedBytes: 0 };
    }

    const images = resolveImagesBinding(env);
    if (!images) {
      if (opts?.jobId) {
        await recordCompressOutcome(db, opts.jobId, "skipped");
      }
      return { ok: false, skipped: true, generatedVariants: 0, savedBytes: 0 };
    }

    let s3Cfg: StoredStorageConfig = DEFAULT_STORAGE_S3;
    const rawS3 = (s3Res?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    if (rawS3) {
      try {
        s3Cfg = { ...DEFAULT_STORAGE_S3, ...(JSON.parse(rawS3) as Partial<StoredStorageConfig>) };
      } catch {
        s3Cfg = DEFAULT_STORAGE_S3;
      }
    }

    const r2 = resolveR2Bucket(env);
    let origBytes: Uint8Array | null = null;
    if (r2) {
      const obj = await r2.bucket.get(asset.key);
      if (obj) {
        origBytes = new Uint8Array(await obj.arrayBuffer());
      }
    } else if (
      s3Cfg.s3Endpoint &&
      s3Cfg.s3Bucket &&
      s3Cfg.s3AccessKeyId &&
      s3Cfg.s3SecretAccessKey
    ) {
      const res = await fetchS3Object(s3Cfg, asset.key, "GET");
      if (res) {
        origBytes = new Uint8Array(await res.arrayBuffer());
      }
    }

    if (!origBytes || origBytes.byteLength === 0) {
      if (opts?.jobId) {
        await recordCompressOutcome(db, opts.jobId, "skipped");
      }
      return { ok: false, skipped: true, generatedVariants: 0, savedBytes: 0 };
    }

    let detectedMimeType: string | undefined;
    if (isGenericAsset) {
      const detected = sniffImageMimeFromBytes(origBytes);
      if (!detected || !isCompressibleImageMime(detected.mimeType, { allowAnimated: true })) {
        if (detected) {
          await storeMediaVariants(env, db, asset, [], {
            s3Cfg,
            detectedMimeType: detected.mimeType,
          });
        }
        if (opts?.jobId) {
          await recordCompressOutcome(db, opts.jobId, "skipped");
        }
        return { ok: true, skipped: true, generatedVariants: 0, savedBytes: 0 };
      }
      detectedMimeType = detected.mimeType;
    }

    const effectiveMime =
      (detectedMimeType ?? asset.mime_type).split(";")[0]?.trim().toLowerCase() ?? "";
    const isAnimatedSource = effectiveMime === "image/gif" || effectiveMime === "image/webp";

    let origWidth = asset.width ?? 0;
    let origHeight = asset.height ?? 0;
    const bindingAny = images.binding as ImagesBinding & {
      info?: (stream: ReadableStream<Uint8Array>) => Promise<{ width?: number; height?: number }>;
    };
    if ((!origWidth || !origHeight) && typeof bindingAny.info === "function") {
      try {
        const infoStream = new Response(origBytes as unknown as BodyInit).body!;
        const info = (await bindingAny.info(infoStream)) as {
          width?: number;
          height?: number;
        };
        if (info?.width && info?.height) {
          origWidth = info.width;
          origHeight = info.height;
        }
      } catch {
        // Fall back to default preset list
      }
    }

    const targetSpecs =
      origWidth > 0
        ? selectTargetPresetsForDimensions(origWidth)
        : MEDIA_VARIANT_PRESETS.map((spec) => ({ ...spec, targetWidth: spec.maxWidth }));

    const transformResults = await Promise.all(
      targetSpecs.map(async (spec) => {
        const stream = new Response(origBytes as unknown as BodyInit).body!;
        const result = await images.binding
          .input(stream)
          .transform({ width: spec.targetWidth, fit: "scale-down" })
          .output({
            format: "image/webp",
            quality: spec.quality,
            ...(isAnimatedSource ? { anim: true } : {}),
          });
        const outBytes = new Uint8Array(await new Response(result.image()).arrayBuffer());
        const outMime =
          (result.contentType() || "image/webp").split(";")[0]?.trim().toLowerCase() ||
          "image/webp";
        if (
          outBytes.byteLength >= origBytes.byteLength * 0.95 &&
          ((origWidth > 0 && spec.targetWidth >= origWidth) || outMime === "image/gif")
        ) {
          return null;
        }
        const outW = spec.targetWidth;
        const outH =
          origWidth > 0 && origHeight > 0
            ? Math.max(1, Math.round((origHeight * outW) / origWidth))
            : outW;
        return {
          variant: {
            preset: spec.preset,
            width: outW,
            height: outH,
            bytes: outBytes,
            mimeType: outMime,
          } satisfies IncomingMediaVariant,
          saved:
            outBytes.byteLength < origBytes.byteLength
              ? origBytes.byteLength - outBytes.byteLength
              : 0,
        };
      }),
    );

    const incoming: IncomingMediaVariant[] = [];
    let savedBytes = 0;
    for (const item of transformResults) {
      if (!item) continue;
      incoming.push(item.variant);
      savedBytes += item.saved;
    }

    if (incoming.length > 0 || (origWidth > 0 && origHeight > 0) || detectedMimeType) {
      const stored = await storeMediaVariants(env, db, asset, incoming, {
        s3Cfg,
        sourceWidth: origWidth > 0 ? origWidth : undefined,
        sourceHeight: origHeight > 0 ? origHeight : undefined,
        detectedMimeType,
      });
      if (incoming.length > 0 && stored.length === 0) {
        if (opts?.jobId) {
          await recordCompressOutcome(db, opts.jobId, "skipped");
        }
        return { ok: true, skipped: true, generatedVariants: 0, savedBytes: 0 };
      }
    }

    if (opts?.jobId) {
      await recordCompressOutcome(db, opts.jobId, "completed", {
        generatedVariants: incoming.length,
        savedBytes,
      });
    }

    return { ok: true, generatedVariants: incoming.length, savedBytes };
  } catch (err) {
    if (opts?.jobId && !opts.skipFailureRecord) {
      await recordCompressOutcome(db, opts.jobId, "failed", {
        errorMessage: err instanceof Error ? err.message : String(err),
      }).catch(() => {});
    }
    return { ok: false, generatedVariants: 0, savedBytes: 0 };
  }
}
