import {
  buildR2CacheControl,
  buildVariantStorageKey,
  type MediaVariantDTO,
  type MediaVariantPreset,
  normalizeR2CacheConfig,
} from "@openrin/contracts";
import { prepareCacheEpochBumpStatement, SETTING_KEYS } from "@openrin/core";
import type { TableRow } from "@openrin/db";
import type { RinEnv } from "@openrin/server";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import {
  DEFAULT_MEDIA_CACHE_CONTROL,
  deleteStorageObject,
  putStorageObject,
} from "@openrin/server/storage";
import { type IncomingMediaVariant, toMediaVariantDto } from "./media-compress-job.ts";

export async function storeMediaVariants(
  env: RinEnv,
  db: D1Database,
  asset: { id: number; key: string; storage_backend?: string },
  incomingVariants: readonly IncomingMediaVariant[],
  opts?: {
    s3Cfg?: StoredStorageConfig | null;
    rawR2Cache?: unknown;
    skipAssetVerify?: boolean;
    extraStatements?: readonly D1PreparedStatement[];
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
  const needsR2CacheLookup = incomingVariants.length > 0 && opts?.rawR2Cache === undefined;
  let resolvedS3Cfg: StoredStorageConfig | null = opts?.s3Cfg ?? null;
  let resolvedRawR2Cache: unknown = opts?.rawR2Cache;

  const preStmts: D1PreparedStatement[] = [];
  const verifyIdx = opts?.skipAssetVerify ? -1 : preStmts.length;
  if (!opts?.skipAssetVerify) {
    preStmts.push(db.prepare("SELECT id FROM media_assets WHERE id = ? LIMIT 1").bind(asset.id));
  }
  const settingKeysToLoad: string[] = [];
  if (needsS3Lookup) settingKeysToLoad.push(SETTING_KEYS.STORAGE_S3);
  if (needsR2CacheLookup) settingKeysToLoad.push(SETTING_KEYS.R2_CACHE_CONFIG);
  const settingsIdx = settingKeysToLoad.length > 0 ? preStmts.length : -1;
  if (settingKeysToLoad.length > 0) {
    preStmts.push(
      db
        .prepare(
          `SELECT key, value_json FROM site_settings WHERE key IN (${settingKeysToLoad.map(() => "?").join(", ")})`,
        )
        .bind(...settingKeysToLoad),
    );
  }

  if (preStmts.length > 0) {
    const preResults =
      preStmts.length === 1 ? [await preStmts[0]!.all()] : await db.batch(preStmts);
    if (verifyIdx >= 0 && !preResults[verifyIdx]?.results?.[0]) {
      return [];
    }
    if (settingsIdx >= 0) {
      const settingRows = (preResults[settingsIdx]?.results ?? []) as Array<{
        key: string;
        value_json?: string;
      }>;
      if (needsS3Lookup) {
        const rawS3 = settingRows.find((r) => r.key === SETTING_KEYS.STORAGE_S3)?.value_json;
        if (rawS3) {
          try {
            resolvedS3Cfg = JSON.parse(rawS3) as StoredStorageConfig | null;
          } catch {
            resolvedS3Cfg = DEFAULT_STORAGE_S3;
          }
        } else {
          resolvedS3Cfg = DEFAULT_STORAGE_S3;
        }
      }
      if (needsR2CacheLookup) {
        const rawCache = settingRows.find(
          (r) => r.key === SETTING_KEYS.R2_CACHE_CONFIG,
        )?.value_json;
        if (rawCache) {
          try {
            resolvedRawR2Cache = JSON.parse(rawCache) as unknown;
          } catch {
            resolvedRawR2Cache = null;
          }
        } else {
          resolvedRawR2Cache = null;
        }
      }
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
    const mediaCacheControl = buildR2CacheControl(
      normalizeR2CacheConfig(resolvedRawR2Cache).media,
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

  const setClauses: string[] = [];
  const updateArgs: (string | number)[] = [];
  if (opts?.sourceWidth && opts.sourceWidth > 0 && opts.sourceHeight && opts.sourceHeight > 0) {
    setClauses.push("width = ?", "height = ?");
    updateArgs.push(Math.round(opts.sourceWidth), Math.round(opts.sourceHeight));
  }
  if (opts?.detectedMimeType) {
    setClauses.push("mime_type = ?");
    updateArgs.push(opts.detectedMimeType);
  }
  if (setClauses.length > 0) {
    stmts.push(
      db
        .prepare(`UPDATE media_assets SET ${setClauses.join(", ")} WHERE id = ?`)
        .bind(...updateArgs, asset.id),
    );
  }

  if (uploadedRows.length > 0) {
    stmts.push(prepareCacheEpochBumpStatement(db, nowIso));
  }
  if (opts?.extraStatements?.length) {
    stmts.push(...opts.extraStatements);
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
