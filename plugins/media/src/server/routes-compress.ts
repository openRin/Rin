import {
  type BatchMediaCompressResponse,
  BatchMediaCompressSchema,
  type InferOutput,
  isCompressibleImageMime,
  needsThumbnailGeneration,
} from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { isAdmin, isMissingTableError } from "@openrin/core";
import { chunkArray } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { resolveImagesBinding, resolveTaskQueue } from "@openrin/server/bindings";
import { validateJson } from "@openrin/server/errors";
import { isGenericBinaryMime } from "@openrin/server/image-mime";
import { createBackgroundJob, finishJob } from "@openrin/server/task-manager";
import {
  type BackgroundTaskPayload,
  enqueueTaskBatch,
  requireTaskQueue,
} from "@openrin/server/task-queue";
import {
  readBatchMediaCompressJob,
  startBatchMediaCompressJob,
} from "../lib/media-compress-job.ts";
import { assertNoActiveCompressJob } from "./storage-helpers.ts";

export function registerMediaCompressRoutes(app: Router<ServerEnv>): void {
  app.get("/compress-batch/status", async (c) => {
    const job = await readBatchMediaCompressJob(c.get("rawDb"));
    return c.json({
      job,
      imagesBound: Boolean(resolveImagesBinding(c.env)),
      queueBound: Boolean(resolveTaskQueue(c.env)),
    });
  });

  app.post(
    "/compress-batch",
    validateJson(BatchMediaCompressSchema, "media.invalidCompressPayload"),
    async (c) => {
      const user = c.get("user")!;
      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof BatchMediaCompressSchema>>("json");
      const admin = isAdmin(user.role);

      const candidateRows: Array<{
        id: number;
        mime_type: string;
        width: number | null;
        variant_count: number;
      }> = [];
      const uniqueIds = input.assetIds?.length ? [...new Set(input.assetIds)] : [];
      const idChunks = uniqueIds.length ? chunkArray(uniqueIds, 80) : [null];
      const stmts = idChunks.map((chunk) => {
        const conds: string[] = [];
        const args: unknown[] = [];
        if (!admin) {
          conds.push("a.uploader_id = ?");
          args.push(user.id);
        }
        if (chunk) {
          conds.push(`a.id IN (${chunk.map(() => "?").join(", ")})`);
          args.push(...chunk);
        }
        const whereSql = conds.length > 0 ? `WHERE ${conds.join(" AND ")} ` : "";
        const limitSql = chunk ? "" : " LIMIT 500";
        return rawDb
          .prepare(
            `SELECT a.id, a.mime_type, a.width, (SELECT COUNT(*) FROM media_variants mv WHERE mv.asset_id = a.id) AS variant_count FROM media_assets a ${whereSql}ORDER BY a.id DESC${limitSql}`,
          )
          .bind(...args);
      });
      const candidateResults =
        stmts.length === 1 ? [await stmts[0]!.all()] : await rawDb.batch(stmts);
      for (const res of candidateResults) {
        candidateRows.push(...((res.results ?? []) as typeof candidateRows));
      }

      const imagesBound = Boolean(resolveImagesBinding(c.env));
      const pendingIds = candidateRows
        .filter((row) =>
          input.overwrite
            ? isCompressibleImageMime(row.mime_type, { allowAnimated: imagesBound }) ||
              isGenericBinaryMime(row.mime_type)
            : needsThumbnailGeneration(
                {
                  mimeType: row.mime_type,
                  width: row.width,
                  variantCount: Number(row.variant_count ?? 0),
                },
                { allowAnimated: imagesBound },
              ),
        )
        .map((row) => row.id);

      if (!imagesBound) {
        return c.json({
          ok: true,
          mode: "browser",
          jobId: "",
          totalAssets: pendingIds.length,
          pendingAssetIds: pendingIds,
        } satisfies BatchMediaCompressResponse);
      }

      await assertNoActiveCompressJob(rawDb);

      if (pendingIds.length === 0) {
        return c.json({
          ok: true,
          mode: resolveTaskQueue(c.env) ? "queue" : "async",
          jobId: "",
          totalAssets: 0,
        } satisfies BatchMediaCompressResponse);
      }

      requireTaskQueue(c.env);
      const jobId = crypto.randomUUID();
      await startBatchMediaCompressJob(rawDb, jobId, "queue", pendingIds.length);
      let bgJob: { id: string; generation: number } | null = null;
      try {
        bgJob = await createBackgroundJob(rawDb, {
          id: jobId,
          type: "media-compress",
          pluginId: "media",
          title: "adminMedia.taskCompress",
          permission: "media:upload",
          createdBy: user.id,
          dedupeKey: admin ? "media:compress" : `media:compress:${user.id}`,
          total: pendingIds.length,
          status: "running",
          supersedeActive: true,
        });
      } catch (err) {
        if (!isMissingTableError(err)) {
          console.warn("[media] Failed to create media-compress background job:", err);
        }
      }

      const tasks: BackgroundTaskPayload[] = pendingIds.map((assetId) => ({
        type: "media-compress",
        data: { assetId, overwrite: Boolean(input.overwrite), jobId },
        ...(bgJob ? { _job: { id: bgJob.id, generation: bgJob.generation, managed: true } } : {}),
      }));

      try {
        await enqueueTaskBatch(c.env, tasks);
      } catch (err) {
        if (bgJob) {
          await finishJob(rawDb, bgJob.id, "failed", {
            error: err instanceof Error ? err.message : String(err),
          });
        }
        throw err;
      }

      return c.json(
        {
          ok: true,
          mode: "queue",
          jobId,
          totalAssets: pendingIds.length,
        } satisfies BatchMediaCompressResponse,
        202,
      );
    },
  );
}
