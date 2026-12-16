import {
  type BatchMediaCompressResponse,
  BatchMediaCompressSchema,
  type CleanupUnusedMediaResponse,
  type InferOutput,
  isCompressibleImageMime,
  MEDIA_VARIANT_PRESETS,
  type MediaVariantPreset,
  needsThumbnailGeneration,
} from "@openrin/contracts";
import { isAdmin, SETTING_KEYS } from "@openrin/core";
import { batchStatements, deleteRow, type TableRow } from "@openrin/db";
import { resolveImagesBinding, resolveTaskQueue } from "../cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { isGenericBinaryMime } from "../image-mime.ts";
import {
  compressAssetWithImagesBinding,
  type IncomingMediaVariant,
  readBatchMediaCompressJob,
  startBatchMediaCompressJob,
  storeMediaVariants,
} from "../media-compress.ts";
import { MAX_UPLOAD_BYTES, storeUploadedImage } from "../media-upload.ts";
import { listMediaWithReferenceCounts, listMediaWithReferenceCountsAndS3 } from "../media-usage.ts";
import { requirePermission } from "../middleware/auth.ts";
import { Router } from "../router.ts";
import { type BackgroundTaskPayload, enqueueOrRunTaskBatch } from "../runtime.ts";
import type { StoredStorageConfig } from "../settings-store.ts";
import { resolveR2Bucket, signAndFetchS3 } from "../storage.ts";
import { parseIdParam } from "../utils.ts";

function parsePositiveDim(val: unknown): number | undefined {
  if (typeof val !== "string" && typeof val !== "number") return undefined;
  const num = Number.parseInt(String(val), 10);
  return Number.isFinite(num) && num > 0 && num <= 16384 ? num : undefined;
}

const ALLOWED_VARIANT_MIMES = new Set(["image/webp", "image/avif", "image/jpeg", "image/png"]);

function assertValidVariantFile(file: File): string {
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
  }
  const mimeType = file.type || "image/webp";
  if (!ALLOWED_VARIANT_MIMES.has(mimeType)) {
    throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
  }
  return mimeType;
}

function assertContentLengthWithin(rawHeader: string | undefined, maxBytes: number): void {
  const contentLength = Number.parseInt(rawHeader ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
  }
}

async function parseVariantsFromBody(
  body: Record<string, unknown>,
): Promise<IncomingMediaVariant[]> {
  const result: IncomingMediaVariant[] = [];
  for (const spec of MEDIA_VARIANT_PRESETS) {
    const file = body[`variant_${spec.preset}`];
    if (file instanceof File && file.size > 0) {
      const mimeType = assertValidVariantFile(file);
      const w = parsePositiveDim(body[`variant_${spec.preset}_w`]) ?? spec.maxWidth;
      const h = parsePositiveDim(body[`variant_${spec.preset}_h`]) ?? w;
      result.push({
        preset: spec.preset,
        width: w,
        height: h,
        bytes: new Uint8Array(await file.arrayBuffer()),
        mimeType,
      });
    }
  }
  return result;
}

export function createMediaRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("media:upload"));

  app.get("/", async (c) => {
    const user = c.get("user")!;
    const items = await listMediaWithReferenceCounts(
      c.get("rawDb"),
      isAdmin(user.role) ? { limit: 200 } : { uploaderId: user.id, limit: 200 },
    );
    return c.json({ items });
  });

  app.post("/cleanup-unused", async (c) => {
    const user = c.get("user")!;
    const rawDb = c.get("rawDb");

    const { items, s3Cfg } = await listMediaWithReferenceCountsAndS3(
      rawDb,
      isAdmin(user.role) ? { limit: 5000 } : { uploaderId: user.id, limit: 5000 },
    );
    const unused = items.filter((item) => (item.referenceCount ?? 0) === 0);
    if (unused.length === 0) {
      const emptyPayload: CleanupUnusedMediaResponse = {
        ok: true,
        deletedCount: 0,
        deletedIds: [],
        freedBytes: 0,
      };
      return c.json(emptyPayload);
    }

    const r2 = resolveR2Bucket(c.env);

    for (const asset of unused) {
      const keysToDelete = [asset.key, ...(asset.variants?.map((v) => v.key) ?? [])];
      for (const storageKey of keysToDelete) {
        if (asset.storageBackend === "r2" && r2) {
          await r2.bucket.delete(storageKey).catch(() => {});
        } else if (asset.storageBackend === "s3" && s3Cfg?.s3Endpoint && s3Cfg.s3SecretAccessKey) {
          await signAndFetchS3(s3Cfg, "DELETE", storageKey).catch(() => {});
        }
      }
    }

    await batchStatements(
      rawDb,
      unused.map((asset) => rawDb.prepare("DELETE FROM media_assets WHERE id = ?").bind(asset.id)),
    );

    const freedBytes = unused.reduce((acc, item) => acc + item.sizeBytes, 0);
    const payload: CleanupUnusedMediaResponse = {
      ok: true,
      deletedCount: unused.length,
      deletedIds: unused.map((item) => item.id),
      freedBytes,
    };
    return c.json(payload);
  });

  app.post("/upload", async (c) => {
    const user = c.get("user")!;
    assertContentLengthWithin(c.req.header("content-length"), MAX_UPLOAD_BYTES * 2);
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
    }
    const width = parsePositiveDim(body.width);
    const height = parsePositiveDim(body.height);
    const pregeneratedVariants = await parseVariantsFromBody(body);
    const item = await storeUploadedImage(c, file, user.id, {
      width,
      height,
      pregeneratedVariants,
    });
    return c.json({ item }, 201);
  });

  app.post("/:id/variants", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "media.invalidId");
    const db = c.get("db");

    const lookupBatch = await db.batch([
      db.prepare("SELECT * FROM media_assets WHERE id = ? LIMIT 1").bind(id),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3),
    ]);
    const asset = lookupBatch[0]?.results?.[0] as TableRow<"media_assets"> | undefined;
    if (!asset) {
      throw new AppError("NOT_FOUND", 404, "media.notFound");
    }
    if (asset.uploader_id !== user.id && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "media.cannotDeleteOther");
    }

    assertContentLengthWithin(c.req.header("content-length"), MAX_UPLOAD_BYTES * 2);
    const body = await c.req.parseBody();
    const incoming = await parseVariantsFromBody(body);
    if (incoming.length === 0 && body.file instanceof File && typeof body.preset === "string") {
      const preset = body.preset as MediaVariantPreset;
      if (MEDIA_VARIANT_PRESETS.some((p) => p.preset === preset)) {
        const mimeType = assertValidVariantFile(body.file);
        const w = parsePositiveDim(body.width) ?? 320;
        const h = parsePositiveDim(body.height) ?? w;
        incoming.push({
          preset,
          width: w,
          height: h,
          bytes: new Uint8Array(await body.file.arrayBuffer()),
          mimeType,
        });
      }
    }

    let s3Cfg: StoredStorageConfig | null = null;
    const rawS3 = (lookupBatch[1]?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    if (rawS3) {
      try {
        s3Cfg = JSON.parse(rawS3) as StoredStorageConfig | null;
      } catch {
        s3Cfg = null;
      }
    }

    const rawDetectedMime =
      typeof body.detectedMimeType === "string"
        ? body.detectedMimeType.split(";")[0]?.trim().toLowerCase()
        : undefined;
    const validDetectedMime =
      rawDetectedMime &&
      isGenericBinaryMime(asset.mime_type) &&
      ["image/gif", "image/png", "image/jpeg", "image/webp", "image/avif"].includes(rawDetectedMime)
        ? rawDetectedMime
        : undefined;

    const variants = await storeMediaVariants(c.env, db, asset, incoming, {
      s3Cfg,
      sourceWidth: parsePositiveDim(body.sourceWidth),
      sourceHeight: parsePositiveDim(body.sourceHeight),
      detectedMimeType: validDetectedMime,
    });

    return c.json({ ok: true, variants });
  });

  app.get("/compress-batch/status", async (c) => {
    const job = await readBatchMediaCompressJob(c.get("rawDb"));
    return c.json({
      job,
      imagesBound: Boolean(resolveImagesBinding(c.env)),
      queueBound: Boolean(resolveTaskQueue(c.env)),
    });
  });

  app.post(
    "/compress-batch",
    validateJson(BatchMediaCompressSchema, "media.invalidCompressPayload"),
    async (c) => {
      const user = c.get("user")!;
      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof BatchMediaCompressSchema>>("json");
      const admin = isAdmin(user.role);

      const conds: string[] = [];
      const args: unknown[] = [];
      if (!admin) {
        conds.push("a.uploader_id = ?");
        args.push(user.id);
      }
      if (input.assetIds?.length) {
        conds.push(`a.id IN (${input.assetIds.map(() => "?").join(", ")})`);
        args.push(...input.assetIds);
      }
      const whereSql = conds.length > 0 ? `WHERE ${conds.join(" AND ")} ` : "";

      const candidatesRes = await rawDb
        .prepare(
          `SELECT a.id, a.mime_type, a.width, (SELECT COUNT(*) FROM media_variants mv WHERE mv.asset_id = a.id) AS variant_count FROM media_assets a ${whereSql}ORDER BY a.id DESC`,
        )
        .bind(...args)
        .all<{ id: number; mime_type: string; width: number | null; variant_count: number }>();

      const imagesBound = Boolean(resolveImagesBinding(c.env));
      const pendingIds = (candidatesRes.results ?? [])
        .filter((row) =>
          input.overwrite
            ? isCompressibleImageMime(row.mime_type, { allowAnimated: imagesBound }) ||
              isGenericBinaryMime(row.mime_type)
            : needsThumbnailGeneration(
                {
                  mimeType: row.mime_type,
                  width: row.width,
                  variantCount: Number(row.variant_count ?? 0),
                },
                { allowAnimated: imagesBound },
              ),
        )
        .map((row) => row.id);

      if (!imagesBound) {
        const browserPayload: BatchMediaCompressResponse = {
          ok: true,
          mode: "browser",
          jobId: "",
          totalAssets: pendingIds.length,
          pendingAssetIds: pendingIds,
        };
        return c.json(browserPayload);
      }

      if (pendingIds.length === 0) {
        const emptyPayload: BatchMediaCompressResponse = {
          ok: true,
          mode: resolveTaskQueue(c.env) ? "queue" : "async",
          jobId: "",
          totalAssets: 0,
        };
        return c.json(emptyPayload);
      }

      const jobId = crypto.randomUUID();
      const expectedMode = resolveTaskQueue(c.env) ? "queue" : "async";
      await startBatchMediaCompressJob(rawDb, jobId, expectedMode, pendingIds.length);

      const tasks: BackgroundTaskPayload[] = pendingIds.map((assetId) => ({
        type: "media-compress",
        data: { assetId, overwrite: Boolean(input.overwrite), jobId },
      }));

      const mode = await enqueueOrRunTaskBatch(c.env, c.executionCtx, tasks, async (batchTasks) => {
        for (const task of batchTasks) {
          await compressAssetWithImagesBinding(c.env, rawDb, Number(task.data.assetId), {
            overwrite: task.data.overwrite === true,
            jobId,
          });
        }
      });

      const payload: BatchMediaCompressResponse = {
        ok: true,
        mode,
        jobId,
        totalAssets: pendingIds.length,
      };
      return c.json(payload, 202);
    },
  );

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "media.invalidId");

    const db = c.get("db");
    const lookupBatch = await db.batch([
      db.prepare("SELECT * FROM media_assets WHERE id = ? LIMIT 1").bind(id),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.STORAGE_S3),
    ]);
    const asset = lookupBatch[0]?.results?.[0] as TableRow<"media_assets"> | undefined;
    if (!asset) {
      throw new AppError("NOT_FOUND", 404, "media.notFound");
    }

    if (asset.uploader_id !== user.id && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "media.cannotDeleteOther");
    }

    let variantKeys: string[] = [];
    try {
      const variantsRes = await db
        .prepare("SELECT key FROM media_variants WHERE asset_id = ?")
        .bind(id)
        .all<{ key: string }>();
      variantKeys = (variantsRes.results ?? []).map((r) => r.key);
    } catch {
      variantKeys = [];
    }

    const r2 = resolveR2Bucket(c.env);
    let s3Cfg: StoredStorageConfig | null = null;
    if (asset.storage_backend === "s3") {
      const rawS3 = (lookupBatch[1]?.results?.[0] as { value_json?: string } | undefined)
        ?.value_json;
      if (rawS3) {
        try {
          s3Cfg = JSON.parse(rawS3) as StoredStorageConfig | null;
        } catch {
          s3Cfg = null;
        }
      }
    }

    for (const storageKey of [asset.key, ...variantKeys]) {
      if (asset.storage_backend === "r2" && r2) {
        await r2.bucket.delete(storageKey).catch(() => {});
      } else if (asset.storage_backend === "s3" && s3Cfg?.s3Endpoint && s3Cfg.s3SecretAccessKey) {
        await signAndFetchS3(s3Cfg, "DELETE", storageKey).catch(() => {});
      }
    }

    await deleteRow(db, "media_assets", { id });
    return c.json({ ok: true });
  });

  return app;
}
