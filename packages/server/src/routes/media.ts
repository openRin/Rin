import type { MediaAssetDTO } from "@rin/contracts";
import { isAdmin, readSetting, SETTING_KEYS } from "@rin/core";
import { mediaAssets } from "@rin/db";
import { desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { encodeStorageKey, joinStorageKey, resolveR2Bucket, signAndFetchS3 } from "../storage.ts";
import type { StoredStorageConfig } from "./admin-settings.ts";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

function toMediaDto(row: typeof mediaAssets.$inferSelect): MediaAssetDTO {
  return {
    id: row.id,
    key: row.key,
    url: row.url,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    storageBackend: row.storageBackend as "r2" | "s3",
    uploaderId: row.uploaderId,
    createdAt: row.createdAt,
  };
}

export function createMediaRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requirePermission("media:upload"));

  app.get("/", async (c) => {
    const user = c.get("user")!;
    const db = c.get("db");
    const rows = isAdmin(user.role)
      ? await db.select().from(mediaAssets).orderBy(desc(mediaAssets.id)).limit(100)
      : await db
          .select()
          .from(mediaAssets)
          .where(eq(mediaAssets.uploaderId, user.id))
          .orderBy(desc(mediaAssets.id))
          .limit(100);

    return c.json({ items: rows.map(toMediaDto) });
  });

  app.post("/upload", async (c) => {
    const user = c.get("user")!;
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      throw new AppError("VALIDATION_ERROR", 400, 'Expected multipart form field "file"');
    }

    if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
      throw new AppError("VALIDATION_ERROR", 400, "File must be between 1 byte and 10 MB");
    }

    const ext = ALLOWED_IMAGE_MIME_TO_EXT[file.type];
    if (!ext) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        "Unsupported file type. Allowed: PNG, JPEG, WebP, GIF, AVIF",
      );
    }

    const now = new Date();
    const yyyy = now.getUTCFullYear();
    const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
    const s3Cfg = await readSetting<StoredStorageConfig>(c.get("db"), SETTING_KEYS.STORAGE_S3, {
      s3Endpoint: "",
      s3Bucket: "",
      s3Region: "auto",
      s3AccessHost: "",
      s3AccessKeyId: "",
      s3ForcePathStyle: false,
      s3Folder: "",
      s3SecretAccessKey: "",
    });
    const key = joinStorageKey(
      s3Cfg.s3Folder ?? "",
      `uploads/${yyyy}/${mm}/${crypto.randomUUID()}.${ext}`,
    );
    const bytes = new Uint8Array(await file.arrayBuffer());

    let url = "";
    let backend: "r2" | "s3" = "r2";
    const r2 = resolveR2Bucket(c.env);

    if (r2) {
      await r2.bucket.put(key, bytes, {
        httpMetadata: { contentType: file.type },
      });
      const accessHost = s3Cfg.s3AccessHost.trim().replace(/\/+$/, "");
      const encodedKey = encodeStorageKey(key);
      url = accessHost ? `${accessHost}/${encodedKey}` : `/blob/${encodedKey}`;
      backend = "r2";
    } else {
      if (
        !s3Cfg.s3Endpoint ||
        !s3Cfg.s3Bucket ||
        !s3Cfg.s3AccessKeyId ||
        !s3Cfg.s3SecretAccessKey
      ) {
        throw new AppError(
          "BAD_REQUEST",
          400,
          "No media storage configured: bind R2 in Cloudflare Dashboard or configure S3 in Settings",
        );
      }

      const uploaded = await signAndFetchS3(s3Cfg, "PUT", key, bytes, file.type);
      url = uploaded.publicUrl;
      backend = "s3";
    }

    const inserted = await c
      .get("db")
      .insert(mediaAssets)
      .values({
        key,
        url,
        mimeType: file.type,
        sizeBytes: file.size,
        storageBackend: backend,
        uploaderId: user.id,
      })
      .returning();

    return c.json({ item: toMediaDto(inserted[0]!) }, 201);
  });

  app.delete("/:id", async (c) => {
    const user = c.get("user")!;
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "Invalid media ID");
    }

    const db = c.get("db");
    const found = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).limit(1);
    const asset = found[0];
    if (!asset) {
      throw new AppError("NOT_FOUND", 404, "Media asset not found");
    }

    if (asset.uploaderId !== user.id && !isAdmin(user.role)) {
      throw new AppError("FORBIDDEN", 403, "Cannot delete another user's media asset");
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
