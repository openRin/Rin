import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import type { MirrorStatusDTO } from "@openrin/blog-core/contracts";
import { v } from "@openrin/contracts";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import { RENDER_VERSION } from "@openrin/markdown/edge";
import { Router, resolveMirrorBucket, resolveTaskQueue, type ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { skipD1Bookmark } from "@openrin/server/d1-session";
import { AppError } from "@openrin/server/errors";
import { safeJsonParse } from "@openrin/server/utils";
import { getWorkerAssetManifestHash } from "../mirror/asset-fingerprint.ts";
import {
  invalidateMirrorStatusCache,
  readLatestMirrorJob,
  readMirrorStatusSnapshot,
} from "../mirror/storage.ts";
import {
  DEPLOY_ASSETS_HASH_HEADER,
  DEPLOY_FINGERPRINT_HEADER,
  DEPLOY_NONCE_HEADER,
  DEPLOY_NONCE_KEY,
} from "../mirror/types.ts";
import { fullSync, sendFullMirrorJob } from "./mirror-dispatch.ts";
import type { MirrorSyncHandler } from "./types.ts";

const DEPLOY_NONCE_HEX_RE = /^[0-9a-f]{64}$/i;

async function readStaleEntryCount(db: D1Database | undefined): Promise<number> {
  try {
    const row = await db
      ?.prepare("SELECT COUNT(*) AS cnt FROM entry_translations WHERE render_version < ?")
      .bind(RENDER_VERSION)
      .first<{ cnt: number }>();
    const count = Number(row?.cnt ?? 0);
    return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  } catch {
    return 0;
  }
}

const deployNonce = v.object({
  nonce: v.pipe(v.string(), v.regex(DEPLOY_NONCE_HEX_RE)),
  expiresAt: v.number(),
});

export function createPublicMirrorRoutes() {
  const app = new Router<ServerEnv>();
  app.post("/deploy-refresh", async (c) => {
    skipD1Bookmark(c);
    const reject = (error = "Invalid deploy nonce") => c.json({ ok: false, error }, 401);
    const raw = c.req.header(DEPLOY_NONCE_HEADER)?.trim() ?? "";
    const bucket = resolveMirrorBucket(c.env)?.bucket;
    const queue = resolveTaskQueue(c.env);
    if (!bucket || !queue || !DEPLOY_NONCE_HEX_RE.test(raw)) return reject();

    // Check asset manifest BEFORE consuming nonce so stale HTTP isolates trigger backoff retry.
    const expectedAssetsHash = c.req.header(DEPLOY_ASSETS_HASH_HEADER)?.trim() || "";
    const deployAssetsFingerprint = c.req.header(DEPLOY_FINGERPRINT_HEADER)?.trim() || "";
    const workerAssetsHash = await getWorkerAssetManifestHash();
    if (expectedAssetsHash && workerAssetsHash && workerAssetsHash !== expectedAssetsHash) {
      return c.json(
        { ok: false, error: "Stale worker isolate asset manifest", workerAssetsHash },
        503,
      );
    }

    const obj = await bucket.get(DEPLOY_NONCE_KEY).catch(() => null);
    if (!obj) return reject();
    const text = await obj.text().catch(() => null);
    const stored = v.safeParse(deployNonce, safeJsonParse(text, null));
    const discard = async (error?: string) => {
      await bucket
        .delete(DEPLOY_NONCE_KEY)
        .catch((err) => console.warn("[mirror] invalid nonce cleanup failed:", err));
      return reject(error);
    };
    if (!stored.success) return discard();
    const { nonce, expiresAt } = stored.output;
    if (Date.now() > expiresAt) return discard("Deploy nonce expired");
    // Both values are exactly 64 hex digits, so comparison always covers 32 bytes.
    if (!timingSafeEqual(Buffer.from(raw, "hex"), Buffer.from(nonce, "hex"))) return reject();

    // Consumption must succeed before the bootstrap check or job creation.
    await bucket.delete(DEPLOY_NONCE_KEY);
    const bootstrap = c.req.header("X-Rin-Mirror-Bootstrap") === "1";
    const db = c.env.DB;
    if (
      bootstrap &&
      db &&
      !(await readSetting<boolean>(db, SETTING_KEYS.SITE_INITIALIZED, false))
    ) {
      return c.json({ ok: true, queued: false, skipped: "site-uninitialized" }, 200);
    }
    const resolvedExpectedHash = expectedAssetsHash || workerAssetsHash || undefined;
    const data = {
      ...fullSync,
      origin: c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin,
      pathname: "/api/v1/mirror/deploy-refresh",
      method: "POST",
      startedAt: new Date().toISOString(),
      ...(resolvedExpectedHash ? { expectedAssetsHash: resolvedExpectedHash } : {}),
      ...(deployAssetsFingerprint ? { deployAssetsFingerprint } : {}),
    };
    const source = bootstrap ? "deploy-bootstrap" : "deploy-refresh";
    await sendFullMirrorJob(db, queue.binding, data, { scope: "full", source });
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

    const { bucket, bindingName } = mirror;
    const [snapshot, staleEntryCount, job] = await Promise.all([
      readMirrorStatusSnapshot(bucket, { prefix: bindingName, bypassCache: true }),
      readStaleEntryCount(c.env.DB),
      readLatestMirrorJob(c.env.DB),
    ]);
    const status = { ...snapshot, bound: true, bindingName, siteOrigin, job, staleEntryCount };
    return c.json(status satisfies MirrorStatusDTO);
  });

  app.post("/sync", requirePermission("site:manage"), async (c) => {
    const mirror = resolveMirrorBucket(c.env);
    const onMirrorSync = getMirrorSync();
    if (!mirror || !onMirrorSync) {
      throw AppError.raw("BAD_REQUEST", 400, "R2 mirror bucket (SITE_BUCKET) is not configured");
    }
    const url = new URL(c.req.url);
    const origin = c.env.SITE_ORIGIN?.trim() || url.origin;
    const background = url.searchParams.get("background") === "1";
    invalidateMirrorStatusCache(mirror.bucket);
    try {
      const result = await onMirrorSync(origin, c.env, { background });
      if (result.accepted !== true) return c.json(result, 200);
      c.header("X-Rin-Task-Queued", "1");
      return c.json(result, 202);
    } finally {
      invalidateMirrorStatusCache(mirror.bucket);
    }
  });

  return app;
}
