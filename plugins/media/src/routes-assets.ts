import {
  type BatchMediaResponse,
  BatchMediaSchema,
  type CleanupUnusedMediaResponse,
  type InferOutput,
} from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { isAdmin, SETTING_KEYS } from "@openrin/core";
import { batchStatements, chunkArray, deleteRow, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { AppError, validateJson } from "@openrin/server/errors";
import { listMediaWithReferenceCountsAndS3 } from "@openrin/server/media-usage";
import { deleteStorageObjectsBatch } from "@openrin/server/storage";
import { parseIdParam, parseOptionalPagination } from "@openrin/server/utils";
import { assertNoActiveCompressJob, parseS3Config } from "./storage-helpers.ts";

export function registerMediaAssetRoutes(app: Router<ServerEnv>): void {
  app.get("/", async (c) => {
    const user = c.get("user")!;
    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 100 });
    const { items, total } = await listMediaWithReferenceCountsAndS3(c.get("rawDb"), {
      ...(isAdmin(user.role) ? {} : { uploaderId: user.id }),
      limit: pagination?.limit ?? 200,
      offset: pagination?.offset ?? 0,
      env: c.env,
      executionCtx: c.executionCtx,
    });
    return c.json({ items, total });
  });

  app.post("/cleanup-unused", async (c) => {
    const user = c.get("user")!;
    const rawDb = c.get("rawDb");
    await assertNoActiveCompressJob(rawDb);

    const { items, s3Cfg } = await listMediaWithReferenceCountsAndS3(
      rawDb,
      isAdmin(user.role) ? { limit: 5000 } : { uploaderId: user.id, limit: 5000 },
    );
    const unused = items.filter((item) => (item.referenceCount ?? 0) === 0);
    if (unused.length === 0) {
      return c.json({
        ok: true,
        deletedCount: 0,
        deletedIds: [],
        freedBytes: 0,
      } satisfies CleanupUnusedMediaResponse);
    }

    const keysByBackend = new Map<"r2" | "s3", string[]>();
    for (const asset of unused) {
      const list = keysByBackend.get(asset.storageBackend) ?? [];
      list.push(asset.key, ...(asset.variants?.map((v) => v.key) ?? []));
      keysByBackend.set(asset.storageBackend, list);
    }
    for (const [backend, keys] of keysByBackend) {
      await deleteStorageObjectsBatch(c.env, s3Cfg, keys, backend);
    }

    const unusedIds = unused.map((item) => item.id);
    await batchStatements(
      rawDb,
      chunkArray(unusedIds, 80).map((chunk) =>
        rawDb
          .prepare(`DELETE FROM media_assets WHERE id IN (${chunk.map(() => "?").join(", ")})`)
          .bind(...chunk),
      ),
    );

    const freedBytes = unused.reduce((acc, item) => acc + item.sizeBytes, 0);
    return c.json({
      ok: true,
      deletedCount: unused.length,
      deletedIds: unusedIds,
      freedBytes,
    } satisfies CleanupUnusedMediaResponse);
  });

  app.post("/batch", validateJson(BatchMediaSchema, "media.invalidBatchPayload"), async (c) => {
    const user = c.get("user")!;
    const rawDb = c.get("rawDb");
    await assertNoActiveCompressJob(rawDb);

    const input = c.req.valid<InferOutput<typeof BatchMediaSchema>>("json");
    const uniqueIds = [...new Set(input.ids)];
    const admin = isAdmin(user.role);
    const chunks = chunkArray(uniqueIds, 80);

    const assetStmts = chunks.map((chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      const args = admin ? chunk : [...chunk, user.id];
      return rawDb
        .prepare(
          `SELECT id, key, size_bytes, storage_backend FROM media_assets WHERE id IN (${placeholders})${admin ? "" : " AND uploader_id = ?"}`,
        )
        .bind(...args);
    });
    const variantStmts = chunks.map((chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      return rawDb
        .prepare(`SELECT asset_id, key FROM media_variants WHERE asset_id IN (${placeholders})`)
        .bind(...chunk);
    });
    const s3Stmt = rawDb
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.STORAGE_S3);

    const lookupResults = await rawDb.batch([...assetStmts, ...variantStmts, s3Stmt]);
    const matchedAssets: Array<{
      id: number;
      key: string;
      size_bytes: number;
      storage_backend: "r2" | "s3";
    }> = [];
    for (let i = 0; i < assetStmts.length; i++) {
      for (const row of (lookupResults[i]?.results ?? []) as typeof matchedAssets) {
        matchedAssets.push(row);
      }
    }

    if (matchedAssets.length === 0) {
      return c.json({
        ok: true,
        action: input.action,
        affectedCount: 0,
        affectedIds: [],
        freedBytes: 0,
      } satisfies BatchMediaResponse);
    }

    const variantsByAsset = new Map<number, string[]>();
    for (let i = assetStmts.length; i < assetStmts.length + variantStmts.length; i++) {
      for (const row of (lookupResults[i]?.results ?? []) as Array<{
        asset_id: number;
        key: string;
      }>) {
        const list = variantsByAsset.get(row.asset_id) ?? [];
        list.push(row.key);
        variantsByAsset.set(row.asset_id, list);
      }
    }

    const s3Cfg = matchedAssets.some((asset) => asset.storage_backend === "s3")
      ? parseS3Config(
          (
            lookupResults[lookupResults.length - 1]?.results?.[0] as
              | { value_json?: string }
              | undefined
          )?.value_json,
        )
      : null;

    const keysByBackend = new Map<"r2" | "s3", string[]>();
    for (const asset of matchedAssets) {
      const list = keysByBackend.get(asset.storage_backend) ?? [];
      list.push(asset.key, ...(variantsByAsset.get(asset.id) ?? []));
      keysByBackend.set(asset.storage_backend, list);
    }
    for (const [backend, keys] of keysByBackend) {
      await deleteStorageObjectsBatch(c.env, s3Cfg, keys, backend);
    }

    const matchedIds = matchedAssets.map((asset) => asset.id);
    await batchStatements(
      rawDb,
      chunkArray(matchedIds, 80).map((chunk) =>
        rawDb
          .prepare(`DELETE FROM media_assets WHERE id IN (${chunk.map(() => "?").join(", ")})`)
          .bind(...chunk),
      ),
    );

    const freedBytes = matchedAssets.reduce((sum, item) => sum + item.size_bytes, 0);
    return c.json({
      ok: true,
      action: input.action,
      affectedCount: matchedAssets.length,
      affectedIds: matchedIds,
      freedBytes,
    } satisfies BatchMediaResponse);
  });

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "media.invalidId");
    const db = c.get("db");
    await assertNoActiveCompressJob(db);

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

    const s3Cfg =
      asset.storage_backend === "s3"
        ? parseS3Config(
            (lookupBatch[1]?.results?.[0] as { value_json?: string } | undefined)?.value_json,
          )
        : null;

    await deleteStorageObjectsBatch(
      c.env,
      s3Cfg,
      [asset.key, ...variantKeys],
      asset.storage_backend as "r2" | "s3",
    );
    await deleteRow(db, "media_assets", { id });
    return c.json({ ok: true });
  });
}
