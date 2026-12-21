import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import type { MirrorStatusDTO } from "@openrin/blog-core/contracts";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import { RENDER_VERSION } from "@openrin/markdown/edge";
import { Router, resolveMirrorBucket, resolveTaskQueue, type ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { setCacheScope, skipD1Bookmark } from "@openrin/server/cache-scope";
import { AppError } from "@openrin/server/errors";
import { createBackgroundJob } from "@openrin/server/task-manager";
import {
  createInitialMirrorJob,
  invalidateMirrorStatusCache,
  readMirrorStatusSnapshot,
  writeMirrorSyncProgress,
} from "../mirror/storage.ts";
import { finishMirrorTaskIfLive } from "../mirror/task-job-sync.ts";
import { DEPLOY_NONCE_HEADER, DEPLOY_NONCE_KEY } from "../mirror/types.ts";
import type { MirrorSyncHandler } from "./types.ts";

const DEPLOY_NONCE_HEX_RE = /^[0-9a-f]{64}$/i;

async function readStaleEntryCount(db: D1Database | undefined): Promise<number> {
  if (!db) return 0;
  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS cnt FROM entry_translations WHERE render_version < ?")
      .bind(RENDER_VERSION)
      .first<{ cnt: number }>();
    const cnt = Number(row?.cnt ?? 0);
    return Number.isFinite(cnt) && cnt > 0 ? Math.trunc(cnt) : 0;
  } catch {
    return 0;
  }
}

export function createPublicMirrorRoutes() {
  const app = new Router<ServerEnv>();

  app.post("/deploy-refresh", async (c) => {
    setCacheScope(c, "none");
    skipD1Bookmark(c);

    const rawNonce = c.req.header(DEPLOY_NONCE_HEADER)?.trim() ?? "";
    const mirror = resolveMirrorBucket(c.env);
    const queue = resolveTaskQueue(c.env);
    if (!DEPLOY_NONCE_HEX_RE.test(rawNonce) || !mirror || !queue) {
      return c.json({ ok: false, error: "Invalid deploy nonce" }, 401);
    }

    const nonceObj = await mirror.bucket.get(DEPLOY_NONCE_KEY).catch(() => null);
    if (!nonceObj) {
      return c.json({ ok: false, error: "Invalid deploy nonce" }, 401);
    }

    let stored: { nonce?: unknown; expiresAt?: unknown } | null = null;
    try {
      stored = JSON.parse(await nonceObj.text()) as { nonce?: unknown; expiresAt?: unknown };
    } catch {
      await mirror.bucket.delete(DEPLOY_NONCE_KEY).catch(() => {});
      return c.json({ ok: false, error: "Invalid deploy nonce" }, 401);
    }

    if (
      typeof stored?.nonce !== "string" ||
      !DEPLOY_NONCE_HEX_RE.test(stored.nonce) ||
      typeof stored.expiresAt !== "number" ||
      !Number.isFinite(stored.expiresAt)
    ) {
      await mirror.bucket.delete(DEPLOY_NONCE_KEY).catch(() => {});
      return c.json({ ok: false, error: "Invalid deploy nonce" }, 401);
    }

    if (Date.now() > stored.expiresAt) {
      await mirror.bucket.delete(DEPLOY_NONCE_KEY).catch(() => {});
      return c.json({ ok: false, error: "Deploy nonce expired" }, 401);
    }

    const actualBuf = Buffer.from(rawNonce.toLowerCase(), "utf8");
    const expectedBuf = Buffer.from(stored.nonce.toLowerCase(), "utf8");
    const matches =
      actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
    if (!matches) {
      return c.json({ ok: false, error: "Invalid deploy nonce" }, 401);
    }

    // Consume single-use nonce before dispatching background rebuild
    await mirror.bucket.delete(DEPLOY_NONCE_KEY);

    const isBootstrapCheck = c.req.header("X-Rin-Mirror-Bootstrap") === "1";
    if (isBootstrapCheck && c.env.DB) {
      const initialized = await readSetting<boolean>(
        c.env.DB,
        SETTING_KEYS.SITE_INITIALIZED,
        false,
      );
      if (!initialized) {
        return c.json({ ok: true, queued: false, skipped: "site-uninitialized" }, 200);
      }
    }

    const origin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
    const job = createInitialMirrorJob();
    await writeMirrorSyncProgress(mirror.bucket, job).catch(() => {});
    const taskData = {
      origin,
      pathname: "/api/v1/mirror/deploy-refresh",
      method: "POST",
      cacheScopeHeader: "full",
      tier: "full",
      trackProgress: true,
      startedAt: job.startedAt,
    };
    const bgJob = c.env.DB
      ? await createBackgroundJob(c.env.DB, {
          type: "mirror:sync",
          pluginId: "r2-mirror",
          title: "adminSettings.mirrorTaskFull",
          permission: "site:manage",
          dedupeKey: "mirror:full",
          total: 1,
          status: "queued",
          retryable: true,
          retryPayload: taskData,
          meta: { scope: "full", source: isBootstrapCheck ? "deploy-bootstrap" : "deploy-refresh" },
          supersedeActive: true,
        })
      : null;
    try {
      await queue.binding.send({
        type: "mirror:sync",
        data: taskData,
        ...(bgJob ? { _job: { id: bgJob.id, generation: bgJob.generation, managed: true } } : {}),
      });
    } catch (err) {
      if (bgJob && c.env.DB) {
        await finishMirrorTaskIfLive(c.env.DB, bgJob.id, bgJob.generation, "failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }

    return c.json({ ok: true, queued: true }, 202);
  });

  return app;
}

export function createAdminMirrorRoutes(getMirrorSync: () => MirrorSyncHandler | undefined) {
  const app = new Router<ServerEnv>();

  app.get("/status", requirePermission("site:manage"), async (c) => {
    c.header("Cache-Control", "private, no-store");
    const mirror = resolveMirrorBucket(c.env);
    const siteOrigin = c.env.SITE_ORIGIN?.trim() || null;
    if (!mirror) {
      return c.json({
        bound: false,
        bindingName: null,
        initialized: false,
        pageCount: 0,
        epoch: null,
        siteOrigin,
        job: null,
        needsRebuild: false,
        dirtyUpdatedAt: null,
        staleEntryCount: 0,
      } satisfies MirrorStatusDTO);
    }

    const [snapshot, staleEntryCount] = await Promise.all([
      readMirrorStatusSnapshot(mirror.bucket, {
        prefix: mirror.bindingName,
        bypassCache: true,
      }),
      readStaleEntryCount(c.env.DB),
    ]);
    return c.json({
      bound: true,
      bindingName: mirror.bindingName,
      initialized: snapshot.initialized,
      pageCount: snapshot.pageCount,
      epoch: snapshot.epoch,
      siteOrigin,
      job: snapshot.job,
      needsRebuild: snapshot.needsRebuild,
      dirtyUpdatedAt: snapshot.dirtyUpdatedAt,
      staleEntryCount,
    } satisfies MirrorStatusDTO);
  });

  app.post("/sync", requirePermission("site:manage"), async (c) => {
    setCacheScope(c, "none");
    const mirror = resolveMirrorBucket(c.env);
    const onMirrorSync = getMirrorSync();
    if (!mirror || !onMirrorSync) {
      throw AppError.raw("BAD_REQUEST", 400, "R2 mirror bucket (SITE_BUCKET) is not configured");
    }
    const origin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
    const background = new URL(c.req.url).searchParams.get("background") === "1";
    invalidateMirrorStatusCache(mirror.bucket);
    try {
      const result = await onMirrorSync(origin, c.env, { background });
      return c.json(result, result.accepted === true ? 202 : 200);
    } finally {
      invalidateMirrorStatusCache(mirror.bucket);
    }
  });

  return app;
}
