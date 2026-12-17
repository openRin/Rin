import type { Router } from "@openrin/contracts/router";
import { SETTING_KEYS } from "@openrin/core";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { AppError } from "@openrin/server/errors";
import {
  isMediaUrlRewriteJobActive,
  readMediaUrlRewriteJob,
  startMediaUrlRewriteJob,
} from "@openrin/server/media-url-rewrite";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { normalizeHttpUrl } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";

export function registerMediaRewriteRoutes(app: Router<ServerEnv>): void {
  app.get("/rewrite-urls", requirePermission("site:manage"), async (c) => {
    const job = await readMediaUrlRewriteJob(c.get("rawDb"));
    return c.json({ job });
  });

  app.post("/rewrite-urls", requirePermission("site:manage"), async (c) => {
    const rawDb = c.get("rawDb");
    const activeJob = await readMediaUrlRewriteJob(rawDb);
    if (isMediaUrlRewriteJobActive(activeJob)) {
      throw new AppError("CONFLICT", 409, "media.rewriteInProgress");
    }

    const row = await rawDb
      .prepare("SELECT value_json FROM site_settings WHERE key = ?")
      .bind(SETTING_KEYS.STORAGE_S3)
      .first<{ value_json: string }>();
    const cfg = safeJsonParse<StoredStorageConfig>(row?.value_json, DEFAULT_STORAGE_S3);
    const targetHost = normalizeHttpUrl(cfg.s3AccessHost ?? "");

    const res = await startMediaUrlRewriteJob(rawDb, c.env as unknown as RinEnv, {
      targetHost,
      siteOrigin: c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin,
      requireQueue: true,
    });
    return c.json({ queued: true, job: res.job }, 202);
  });
}
