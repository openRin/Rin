import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import type { MirrorStatusDTO, MirrorSyncJobDTO } from "@openrin/blog-core/contracts";
import { Router, resolveMirrorBucket, resolveTaskQueue, type ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { setCacheScope, skipD1Bookmark } from "@openrin/server/cache-scope";
import { AppError } from "@openrin/server/errors";
import { createInitialMirrorJob, writeMirrorSyncProgress } from "../mirror/storage.ts";
import { DEPLOY_NONCE_HEADER, DEPLOY_NONCE_KEY } from "../mirror/types.ts";
import type { MirrorSyncHandler } from "./types.ts";

const DEPLOY_NONCE_HEX_RE = /^[0-9a-f]{64}$/i;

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

    const origin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
    const job = createInitialMirrorJob();
    await writeMirrorSyncProgress(mirror.bucket, job).catch(() => {});
    await queue.binding.send({
      type: "mirror:sync",
      data: {
        origin,
        pathname: "/api/v1/mirror/deploy-refresh",
        method: "POST",
        cacheScopeHeader: "full",
        trackProgress: true,
        startedAt: job.startedAt,
      },
    });

    return c.json({ ok: true, queued: true }, 202);
  });

  return app;
}

export function createAdminMirrorRoutes(getMirrorSync: () => MirrorSyncHandler | undefined) {
  const app = new Router<ServerEnv>();

  app.get("/status", requirePermission("site:manage"), async (c) => {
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
      } satisfies MirrorStatusDTO);
    }

    let pageCount = 0;
    let epoch: number | null = null;
    let initialized = false;
    let job: MirrorSyncJobDTO | null = null;
    let dirtyFlag = false;
    let dirtyUpdatedAt: string | null = null;
    const [manifestObj, progressObj, dirtyObj] = await Promise.all([
      mirror.bucket.get("_rin_mirror_manifest.json").catch(() => null),
      mirror.bucket.get("_rin_mirror_progress.json").catch(() => null),
      mirror.bucket.get("_rin_mirror_dirty.json").catch(() => null),
    ]);
    try {
      if (manifestObj) {
        const parsed = JSON.parse(await manifestObj.text()) as { epoch?: unknown; keys?: unknown };
        if (Array.isArray(parsed.keys)) {
          pageCount = parsed.keys.length;
          initialized = pageCount > 0;
        }
        if (typeof parsed.epoch === "number" && Number.isFinite(parsed.epoch)) {
          epoch = parsed.epoch;
        }
      }
    } catch {
      // Uninitialized or unreadable manifest treated as not yet synced
    }
    try {
      if (progressObj) {
        const parsedJob = JSON.parse(await progressObj.text()) as MirrorSyncJobDTO;
        if (parsedJob && typeof parsedJob.status === "string") {
          if (
            parsedJob.status === "running" &&
            Date.now() - Date.parse(parsedJob.updatedAt) > 120_000
          ) {
            job = {
              ...parsedJob,
              status: "failed",
              finishedAt: parsedJob.updatedAt,
              error: "Sync timed out or was interrupted",
            };
          } else {
            job = parsedJob;
          }
        }
      }
    } catch {
      // Ignore malformed progress marker
    }

    try {
      if (dirtyObj) {
        const parsedDirty = JSON.parse(await dirtyObj.text()) as {
          dirty?: unknown;
          updatedAt?: unknown;
        };
        if (parsedDirty?.dirty === true) {
          dirtyFlag = true;
          dirtyUpdatedAt = typeof parsedDirty.updatedAt === "string" ? parsedDirty.updatedAt : null;
        }
      }
    } catch {
      // Ignore malformed dirty marker
    }

    const needsRebuild = Boolean(initialized && dirtyFlag);
    return c.json({
      bound: true,
      bindingName: mirror.bindingName,
      initialized,
      pageCount,
      epoch,
      siteOrigin,
      job,
      needsRebuild,
      dirtyUpdatedAt: needsRebuild ? dirtyUpdatedAt : null,
    } satisfies MirrorStatusDTO);
  });

  app.post("/sync", requirePermission("site:manage"), async (c) => {
    const onMirrorSync = getMirrorSync();
    if (!resolveMirrorBucket(c.env) || !onMirrorSync) {
      throw AppError.raw("BAD_REQUEST", 400, "R2 mirror bucket (SITE_BUCKET) is not configured");
    }
    const origin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
    const background = new URL(c.req.url).searchParams.get("background") === "1";
    const result = await onMirrorSync(origin, c.env, { background });
    return c.json(result, result.accepted === true ? 202 : 200);
  });

  return app;
}
