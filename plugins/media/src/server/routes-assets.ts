import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import {
  type BatchMediaCompressJobStatus,
  type BatchMediaResponse,
  BatchMediaSchema,
  type CleanupUnusedMediaResponse,
  type InferOutput,
} from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { isAdmin, SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray, type TableRow } from "@openrin/db";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { AppError, validateJson } from "@openrin/server/errors";
import { deleteStorageObjectsBatch, encodeStorageKey } from "@openrin/server/storage";
import { enqueueTaskBatch } from "@openrin/server/task-queue";
import { parseIdParam, parseOptionalPagination, safeJsonParse } from "@openrin/server/utils";
import {
  deleteMediaAssetsChunk,
  MEDIA_BATCH_DELETE_CHUNK,
  MEDIA_BATCH_DELETE_TASK,
} from "../lib/media-batch-delete.ts";
import { isBatchMediaCompressJobActive } from "../lib/media-compress-job.ts";
import { listMediaWithReferenceCountsAndS3 } from "../lib/media-listing.ts";
import { findUnusedMediaAssetIds } from "../lib/media-unused.ts";
import { assertNoActiveCompressJob, parseS3Config } from "./storage-helpers.ts";

async function enqueueMediaBatchDelete(
  env: RinEnv,
  ids: readonly number[],
  admin: boolean,
  userId: number,
): Promise<void> {
  const tasks = chunkArray([...ids], MEDIA_BATCH_DELETE_CHUNK).map((chunk) => ({
    type: MEDIA_BATCH_DELETE_TASK,
    data: {
      assetIds: chunk,
      ...(admin ? {} : { uploaderId: userId }),
    },
  }));
  await enqueueTaskBatch(env, tasks);
}

export function registerMediaAssetRoutes(app: Router<ServerEnv>): void {
  app.get("/", async (c) => {
    const user = c.get("user")!;
    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 100 });
    const { items, total } = await listMediaWithReferenceCountsAndS3(c.get("rawDb"), {
      ...(isAdmin(user.role) ? {} : { uploaderId: user.id }),
      limit: pagination?.limit ?? 200,
      offset: pagination?.offset ?? 0,
      env: c.env,
    });
    return c.json({ items, total });
  });

  app.post("/cleanup-unused", async (c) => {
    const user = c.get("user")!;
    const rawDb = c.get("rawDb");
    const admin = isAdmin(user.role);
    await assertNoActiveCompressJob(rawDb);

    const { unusedIds: fastUnusedIds, usedFastPath } = await findUnusedMediaAssetIds(
      rawDb,
      admin ? undefined : { uploaderId: user.id },
    );
    let unusedIds: number[];
    if (usedFastPath) {
      unusedIds = fastUnusedIds;
    } else {
      const { items } = await listMediaWithReferenceCountsAndS3(
        rawDb,
        admin ? { limit: 5000 } : { uploaderId: user.id, limit: 5000 },
      );
      unusedIds = items.filter((item) => (item.referenceCount ?? 0) === 0).map((item) => item.id);
    }
    if (unusedIds.length === 0) {
      return c.json({
        ok: true,
        deletedCount: 0,
        deletedIds: [],
        freedBytes: 0,
      } satisfies CleanupUnusedMediaResponse);
    }
    if (unusedIds.length > MEDIA_BATCH_DELETE_CHUNK && resolveTaskQueue(c.env)) {
      await enqueueMediaBatchDelete(c.env, unusedIds, admin, user.id);
      return c.json(
        {
          ok: true,
          mode: "queue" as const,
          queuedCount: unusedIds.length,
          deletedCount: 0,
          deletedIds: [],
          freedBytes: 0,
        },
        202,
      );
    }

    const result = await deleteMediaAssetsChunk(
      rawDb,
      c.env,
      unusedIds,
      admin ? undefined : { uploaderId: user.id },
    );
    return c.json({
      ok: true,
      deletedCount: result.deletedCount,
      deletedIds: result.deletedIds,
      freedBytes: result.freedBytes,
    } satisfies CleanupUnusedMediaResponse);
  });

  app.post("/batch", validateJson(BatchMediaSchema, "media.invalidBatchPayload"), async (c) => {
    const user = c.get("user")!;
    const rawDb = c.get("rawDb");
    await assertNoActiveCompressJob(rawDb);

    const input = c.req.valid<InferOutput<typeof BatchMediaSchema>>("json");
    const uniqueIds = [...new Set(input.ids)];
    const admin = isAdmin(user.role);

    if (
      input.action === "delete" &&
      uniqueIds.length > MEDIA_BATCH_DELETE_CHUNK &&
      resolveTaskQueue(c.env)
    ) {
      const idResults = await batchStatements(
        rawDb,
        chunkArray(uniqueIds, 80).map((chunk) => {
          const placeholders = chunk.map(() => "?").join(", ");
          const args = admin ? chunk : [...chunk, user.id];
          return rawDb
            .prepare(
              `SELECT id FROM media_assets WHERE id IN (${placeholders})${admin ? "" : " AND uploader_id = ?"}`,
            )
            .bind(...args);
        }),
        50,
      );
      const matchedIds: number[] = [];
      for (const res of idResults) {
        for (const row of (res?.results ?? []) as Array<{ id?: number }>) {
          if (typeof row.id === "number") matchedIds.push(row.id);
        }
      }
      if (matchedIds.length === 0) {
        return c.json({
          ok: true,
          action: input.action,
          affectedCount: 0,
          affectedIds: [],
          freedBytes: 0,
        } satisfies BatchMediaResponse);
      }
      if (matchedIds.length > MEDIA_BATCH_DELETE_CHUNK) {
        await enqueueMediaBatchDelete(c.env, matchedIds, admin, user.id);
        return c.json(
          {
            ok: true,
            action: input.action,
            mode: "queue" as const,
            queuedCount: matchedIds.length,
            deletedCount: 0,
            affectedCount: 0,
            affectedIds: [],
            freedBytes: 0,
          },
          202,
        );
      }
    }

    const result = await deleteMediaAssetsChunk(
      rawDb,
      c.env,
      uniqueIds,
      admin ? undefined : { uploaderId: user.id },
    );
    return c.json({
      ok: true,
      action: input.action,
      affectedCount: result.deletedCount,
      affectedIds: result.deletedIds,
      freedBytes: result.freedBytes,
    } satisfies BatchMediaResponse);
  });

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "media.invalidId");
    const db = c.get("db");

    const jobStmt = db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(BLOG_SETTING_KEYS.MEDIA_COMPRESS_JOB);
    const assetStmt = db.prepare("SELECT * FROM media_assets WHERE id = ? LIMIT 1").bind(id);
    const s3Stmt = db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.STORAGE_S3);
    const variantsStmt = db.prepare("SELECT key FROM media_variants WHERE asset_id = ?").bind(id);

    let results: D1Result<unknown>[];
    let hasVariantsTable = true;
    try {
      results = await db.batch([jobStmt, assetStmt, s3Stmt, variantsStmt]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes("no such table: media_variants")) throw err;
      hasVariantsTable = false;
      results = await db.batch([jobStmt, assetStmt, s3Stmt]);
    }

    const rawJobJson = (results[0]?.results?.[0] as { value_json?: string } | undefined)
      ?.value_json;
    const job = rawJobJson
      ? safeJsonParse<BatchMediaCompressJobStatus | null>(rawJobJson, null)
      : null;
    if (isBatchMediaCompressJobActive(job)) {
      throw new AppError("CONFLICT", 409, "media.compressInProgress");
    }

    const asset = results[1]?.results?.[0] as TableRow<"media_assets"> | undefined;
    if (!asset) {
      throw new AppError("NOT_FOUND", 404, "media.notFound");
    }
    if (asset.uploader_id !== user.id && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "media.cannotDeleteOther");
    }

    const rawS3Json = (results[2]?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    const variantKeys = hasVariantsTable
      ? ((results[3]?.results ?? []) as Array<{ key: string }>).map((r) => r.key)
      : [];
    const s3Cfg = asset.storage_backend === "s3" ? parseS3Config(rawS3Json) : null;

    await deleteStorageObjectsBatch(
      c.env,
      s3Cfg,
      [asset.key, ...variantKeys],
      asset.storage_backend as "r2" | "s3",
    );

    const refKeys = [
      ...new Set([asset.key, `/blob/${encodeStorageKey(asset.key)}`, asset.url].filter(Boolean)),
    ];
    const deleteAssetStmt = db.prepare("DELETE FROM media_assets WHERE id = ?").bind(id);
    if (refKeys.length > 0) {
      const deleteRefStmt = db
        .prepare(
          `DELETE FROM media_references WHERE media_key IN (${refKeys.map(() => "?").join(", ")})`,
        )
        .bind(...refKeys);
      try {
        await db.batch([deleteAssetStmt, deleteRefStmt]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("no such table: media_references")) throw err;
        await deleteAssetStmt.run();
      }
    } else {
      await deleteAssetStmt.run();
    }
    return c.json({ ok: true });
  });
}
