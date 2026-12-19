import type { Router } from "@openrin/contracts/router";
import { SETTING_KEYS } from "@openrin/core";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { AppError } from "@openrin/server/errors";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { normalizeHttpUrl } from "@openrin/server/storage";
import { safeJsonParse } from "@openrin/server/utils";
import {
  isMediaUrlRewriteJobActive,
  JOB_SETTINGS_KEY,
  parseMediaUrlRewriteJobJson,
  readMediaUrlRewriteJob,
  startMediaUrlRewriteJob,
} from "../lib/media-url-rewrite-job.ts";

export function registerMediaRewriteRoutes(app: Router<ServerEnv>): void {
  app.get("/rewrite-urls", requirePermission("site:manage"), async (c) => {
    const job = await readMediaUrlRewriteJob(c.get("rawDb"));
    return c.json({ job });
  });

  app.post("/rewrite-urls", requirePermission("site:manage"), async (c) => {
    const rawDb = c.get("rawDb");
    const res = await rawDb
      .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
      .bind(JOB_SETTINGS_KEY, SETTING_KEYS.STORAGE_S3)
      .all<{ key: string; value_json: string }>();
    const rows = res.results ?? [];
    const activeJob = parseMediaUrlRewriteJobJson(
      rows.find((r) => r.key === JOB_SETTINGS_KEY)?.value_json,
    );
    if (isMediaUrlRewriteJobActive(activeJob)) {
      throw new AppError("CONFLICT", 409, "media.rewriteInProgress");
    }

    const s3Json = rows.find((r) => r.key === SETTING_KEYS.STORAGE_S3)?.value_json;
    const cfg = safeJsonParse<StoredStorageConfig>(s3Json, DEFAULT_STORAGE_S3);
    const targetHost = normalizeHttpUrl(cfg.s3AccessHost ?? "");

    const startRes = await startMediaUrlRewriteJob(rawDb, c.env as unknown as RinEnv, {
      targetHost,
      siteOrigin: c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin,
      requireQueue: true,
    });
    return c.json({ queued: true, job: startRes.job }, 202);
  });
}
