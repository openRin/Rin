import type { CleanupUnusedMediaResponse } from "@rin/contracts";
import { isAdmin, readSetting, SETTING_KEYS } from "@rin/core";
import { mediaAssets } from "@rin/db";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { storeUploadedImage } from "../media-upload.ts";
import { listMediaWithReferenceCounts } from "../media-usage.ts";
import { requirePermission } from "../middleware/auth.ts";
import { resolveR2Bucket, signAndFetchS3 } from "../storage.ts";
import type { StoredStorageConfig } from "./admin-settings.ts";

export function createMediaRoutes() {
  const app = new Hono<ServerEnv>();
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
    const db = c.get("db");
    const rawDb = c.get("rawDb");

    const items = await listMediaWithReferenceCounts(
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
    const hasS3 = unused.some((item) => item.storageBackend === "s3");
    const s3Cfg = hasS3
      ? await readSetting<StoredStorageConfig | null>(db, SETTING_KEYS.STORAGE_S3, null)
      : null;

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
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "media.invalidId");
    }

    const db = c.get("db");
    const found = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).limit(1);
    const asset = found[0];
    if (!asset) {
      throw new AppError("NOT_FOUND", 404, "media.notFound");
    }

    if (asset.uploaderId !== user.id && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "media.cannotDeleteOther");
    }

    const r2 = resolveR2Bucket(c.env);
    if (asset.storageBackend === "r2" && r2) {
      await r2.bucket.delete(asset.key).catch(() => {});
    } else if (asset.storageBackend === "s3") {
      const s3Cfg = await readSetting<StoredStorageConfig | null>(
        db,
        SETTING_KEYS.STORAGE_S3,
        null,
      );
      if (s3Cfg?.s3Endpoint && s3Cfg.s3SecretAccessKey) {
        await signAndFetchS3(s3Cfg, "DELETE", asset.key).catch(() => {});
      }
    }

    await db.delete(mediaAssets).where(eq(mediaAssets.id, id));
    return c.json({ ok: true });
  });

  return app;
}
