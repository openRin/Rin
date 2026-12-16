import type { CleanupUnusedMediaResponse } from "@openrin/contracts";
import { isAdmin, SETTING_KEYS } from "@openrin/core";
import { deleteRow, type TableRow } from "@openrin/db";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { storeUploadedImage } from "../media-upload.ts";
import { listMediaWithReferenceCounts, listMediaWithReferenceCountsAndS3 } from "../media-usage.ts";
import { requirePermission } from "../middleware/auth.ts";
import { Router } from "../router.ts";
import type { StoredStorageConfig } from "../settings-store.ts";
import { resolveR2Bucket, signAndFetchS3 } from "../storage.ts";
import { parseIdParam } from "../utils.ts";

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
      isAdmin(user.role) ? { limit: 500 } : { uploaderId: user.id, limit: 500 },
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
      if (asset.storageBackend === "r2" && r2) {
        await r2.bucket.delete(asset.key).catch(() => {});
      } else if (asset.storageBackend === "s3" && s3Cfg?.s3Endpoint && s3Cfg.s3SecretAccessKey) {
        await signAndFetchS3(s3Cfg, "DELETE", asset.key).catch(() => {});
      }
    }

    await rawDb.batch(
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
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
    }
    const item = await storeUploadedImage(c, file, user.id);
    return c.json({ item }, 201);
  });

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

    const r2 = resolveR2Bucket(c.env);
    if (asset.storage_backend === "r2" && r2) {
      await r2.bucket.delete(asset.key).catch(() => {});
    } else if (asset.storage_backend === "s3") {
      const rawS3 = (lookupBatch[1]?.results?.[0] as { value_json?: string } | undefined)
        ?.value_json;
      let s3Cfg: StoredStorageConfig | null = null;
      if (rawS3) {
        try {
          s3Cfg = JSON.parse(rawS3) as StoredStorageConfig | null;
        } catch {
          s3Cfg = null;
        }
      }
      if (s3Cfg?.s3Endpoint && s3Cfg.s3SecretAccessKey) {
        await signAndFetchS3(s3Cfg, "DELETE", asset.key).catch(() => {});
      }
    }

    await deleteRow(db, "media_assets", { id });
    return c.json({ ok: true });
  });

  return app;
}
