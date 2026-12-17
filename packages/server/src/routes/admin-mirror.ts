import type { MirrorStatusDTO, MirrorSyncJobDTO } from "@openrin/contracts";
import { resolveMirrorBucket } from "../cf-bindings.ts";
import type { RinEnv, ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { Router } from "../router.ts";

export type MirrorSyncHandler = (
  origin: string,
  env: RinEnv,
  options?: { background?: boolean },
) => Promise<Record<string, unknown>>;

export function createAdminMirrorRoutes(onMirrorSync?: MirrorSyncHandler) {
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
    if (!resolveMirrorBucket(c.env) || !onMirrorSync) {
      throw new AppError("BAD_REQUEST", 400, "R2 mirror bucket (SITE_BUCKET) is not configured");
    }
    const origin = c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin;
    const background = new URL(c.req.url).searchParams.get("background") === "1";
    const result = await onMirrorSync(origin, c.env, { background });
    return c.json(result, result.accepted === true ? 202 : 200);
  });

  return app;
}
