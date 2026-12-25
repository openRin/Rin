import { v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { hasPermission } from "@openrin/core";
import { queryAll, sql } from "@openrin/db";
import { type MarkdownPluginHooks, RENDER_VERSION } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { requireAuth } from "@openrin/server/auth";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { AppError, validationErrorResponse } from "@openrin/server/errors";
import { createBackgroundJob, finishJob } from "@openrin/server/task-manager";
import { enqueueTask } from "@openrin/server/task-queue";
import {
  assertCanManageMoments,
  isMissingMomentRenderVersionColumnError,
} from "./moments-helpers.ts";
import { RERENDER_STALE_MOMENTS_TASK, rerenderStaleMomentsBatch } from "./stale-renders-worker.ts";

const DEFAULT_RERENDER_BATCH_SIZE = 10;
const MIN_RERENDER_BATCH_SIZE = 1;
const MAX_RERENDER_BATCH_SIZE = 25;

export const RerenderStaleMomentsSchema = v.object({
  batchSize: v.optional(v.number()),
  targetVersion: v.optional(v.number()),
});

export interface StaleMomentItemDTO {
  id: number;
  authorId: number;
  renderVersion: number;
  updatedAt: string;
}

export interface StaleMomentsResponse {
  items: StaleMomentItemDTO[];
  currentRenderVersion: number;
  outdatedCount: number;
  minCachedVersion: number | null;
  migrationRequired?: boolean;
}

export interface RerenderStaleMomentsResponse {
  queued?: boolean;
  jobId?: string;
  total?: number;
  processed: number;
  failed: number;
  remaining: number;
  currentRenderVersion: number;
  cacheEpoch?: number;
}

export function createMomentsAdminRoutes(
  getMarkdownHooks?: () => MarkdownPluginHooks | undefined,
): Router<ServerEnv> {
  const app = new Router<ServerEnv>();
  app.use("*", requireAuth);

  app.get("/stale-renders", async (c) => {
    const user = c.get("user")!;
    assertCanManageMoments(user.role);

    const rawTargetVersion = Number.parseInt(c.req.query("targetVersion") ?? "", 10);
    const targetVersion =
      Number.isFinite(rawTargetVersion) && rawTargetVersion >= RENDER_VERSION
        ? Math.min(rawTargetVersion, 10000)
        : RENDER_VERSION;

    const summaryOnly = c.req.query("summaryOnly") === "1" || c.req.query("summaryOnly") === "true";
    const db = c.get("db");
    const isAny = hasPermission(user.role, "moments:manage:any");
    const authorFilter = isAny ? sql`` : sql` AND author_id = ${user.id}`;

    try {
      if (summaryOnly) {
        const aggRows = await queryAll<{ cnt: number; min_ver: number | null }>(
          db,
          sql`SELECT COUNT(*) AS cnt, MIN(render_version) AS min_ver FROM moments WHERE render_version < ${targetVersion}${authorFilter}`,
        );
        const count = Number(aggRows[0]?.cnt ?? 0);
        const minVer =
          count > 0 && aggRows[0]?.min_ver !== null && aggRows[0]?.min_ver !== undefined
            ? Number(aggRows[0].min_ver)
            : null;
        return c.json({
          items: [],
          currentRenderVersion: targetVersion,
          outdatedCount: count,
          minCachedVersion: minVer,
        } satisfies StaleMomentsResponse);
      }

      const rawLimit = Number.parseInt(c.req.query("limit") ?? "", 10);
      const rawOffset = Number.parseInt(c.req.query("offset") ?? "", 10);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
      const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

      const rows = await queryAll<{
        id: number;
        author_id: number;
        render_version: number;
        updated_at: string;
      }>(
        db,
        sql`SELECT id, author_id, render_version, updated_at FROM moments WHERE render_version < ${targetVersion}${authorFilter} ORDER BY id ASC LIMIT ${limit} OFFSET ${offset}`,
      );

      const items: StaleMomentItemDTO[] = rows.map((r) => ({
        id: r.id,
        authorId: r.author_id,
        renderVersion: Number(r.render_version ?? 0),
        updatedAt: r.updated_at,
      }));
      return c.json({
        items,
        currentRenderVersion: targetVersion,
        outdatedCount: items.length,
        minCachedVersion: items.length > 0 ? Math.min(...items.map((i) => i.renderVersion)) : null,
      } satisfies StaleMomentsResponse);
    } catch (err) {
      if (isMissingMomentRenderVersionColumnError(err)) {
        return c.json({
          items: [],
          currentRenderVersion: targetVersion,
          outdatedCount: 0,
          minCachedVersion: null,
          migrationRequired: true,
        } satisfies StaleMomentsResponse);
      }
      throw err;
    }
  });

  app.post("/stale-renders/rerender", async (c) => {
    const user = c.get("user")!;
    assertCanManageMoments(user.role);

    let rawBody: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim().length > 0) {
        rawBody = JSON.parse(text);
      }
    } catch {
      return validationErrorResponse(c, "moments.invalidRenderPayload", [
        { message: "Invalid JSON body" },
      ]);
    }
    const parsed = v.safeParse(RerenderStaleMomentsSchema, rawBody);
    if (!parsed.success) {
      return validationErrorResponse(c, "moments.invalidRenderPayload", parsed.issues);
    }

    const input = parsed.output;
    const batchSize =
      input.batchSize !== undefined && Number.isFinite(input.batchSize)
        ? Math.min(
            MAX_RERENDER_BATCH_SIZE,
            Math.max(MIN_RERENDER_BATCH_SIZE, Math.trunc(input.batchSize)),
          )
        : DEFAULT_RERENDER_BATCH_SIZE;
    const targetVersion =
      input.targetVersion !== undefined &&
      Number.isFinite(input.targetVersion) &&
      input.targetVersion >= 1
        ? Math.min(Math.trunc(input.targetVersion), RENDER_VERSION)
        : RENDER_VERSION;

    const db = c.get("db");
    const isAny = hasPermission(user.role, "moments:manage:any");
    const wantBackground =
      c.req.query("background") === "1" || c.req.query("background") === "true";

    try {
      if (wantBackground && resolveTaskQueue(c.env)) {
        const countRow = isAny
          ? await db
              .prepare("SELECT COUNT(*) AS cnt FROM moments WHERE render_version < ?")
              .bind(targetVersion)
              .first<{ cnt?: number }>()
          : await db
              .prepare(
                "SELECT COUNT(*) AS cnt FROM moments WHERE render_version < ? AND author_id = ?",
              )
              .bind(targetVersion, user.id)
              .first<{ cnt?: number }>();
        const total = Number(countRow?.cnt ?? 0);
        if (total <= 0) {
          return c.json({
            queued: false,
            processed: 0,
            failed: 0,
            remaining: 0,
            currentRenderVersion: targetVersion,
          } satisfies RerenderStaleMomentsResponse);
        }
        const dedupeKey = isAny
          ? RERENDER_STALE_MOMENTS_TASK
          : `${RERENDER_STALE_MOMENTS_TASK}:${user.id}`;
        const job = await createBackgroundJob(c.get("rawDb"), {
          type: RERENDER_STALE_MOMENTS_TASK,
          pluginId: "moments",
          title: "adminMoments.taskRerenderStale",
          permission: isAny ? "moments:manage:any" : "moments:manage:own",
          createdBy: user.id,
          dedupeKey,
          total,
          status: "queued",
          supersedeActive: true,
        });
        try {
          await enqueueTask(c.env, {
            type: RERENDER_STALE_MOMENTS_TASK,
            data: {
              targetVersion,
              batchSize,
              ...(isAny ? {} : { authorId: user.id }),
              hadProcessed: false,
            },
            ...(job ? { _job: { id: job.id, generation: job.generation, managed: true } } : {}),
          });
        } catch (err) {
          if (job) {
            await finishJob(c.get("rawDb"), job.id, "failed", {
              error: err instanceof Error ? err.message : String(err),
            });
          }
          throw err;
        }
        return c.json(
          {
            queued: true,
            jobId: job?.id ?? "",
            total,
            processed: 0,
            failed: 0,
            remaining: total,
            currentRenderVersion: targetVersion,
          } satisfies RerenderStaleMomentsResponse,
          202,
        );
      }

      const result = await rerenderStaleMomentsBatch(db, {
        targetVersion,
        batchSize,
        authorId: isAny ? undefined : user.id,
        markdownHooks: getMarkdownHooks?.(),
      });
      return c.json({
        processed: result.processed,
        failed: result.failed,
        remaining: result.remaining,
        currentRenderVersion: targetVersion,
        ...(result.cacheEpoch !== undefined ? { cacheEpoch: result.cacheEpoch } : {}),
      } satisfies RerenderStaleMomentsResponse);
    } catch (err) {
      if (isMissingMomentRenderVersionColumnError(err)) {
        throw new AppError("CONFLICT", 409, "moments.renderVersionMigrationRequired");
      }
      throw err;
    }
  });

  return app;
}
