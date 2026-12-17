import {
  isCompressibleImageMime,
  MEDIA_VARIANT_PRESETS,
  MIN_THUMBNAIL_SOURCE_WIDTH,
  selectTargetPresetsForDimensions,
} from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import type { TableRow } from "@openrin/db";
import type { RinEnv } from "@openrin/server";
import { resolveImagesBinding, resolveR2Bucket } from "@openrin/server/bindings";
import { isGenericBinaryMime, sniffImageMimeFromBytes } from "@openrin/server/image-mime";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { fetchS3Object } from "@openrin/server/storage";
import { type IncomingMediaVariant, recordCompressOutcome } from "./media-compress-job.ts";
import { storeMediaVariants } from "./media-compress-variants.ts";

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
