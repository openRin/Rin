import {
  type RerenderStaleEntriesInput,
  type RerenderStaleEntriesResponse,
  RerenderStaleEntriesSchema,
  type StaleRenderItemDTO,
  type StaleRendersResponse,
} from "@openrin/blog-core/contracts";
import { type RinD1Database, type SupportedLocale, v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { hasPermission } from "@openrin/core";
import { queryAll, sql } from "@openrin/db";
import { type MarkdownPluginHooks, RENDER_VERSION } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { AppError, validationErrorResponse } from "@openrin/server/errors";
import { createBackgroundJob, finishJob } from "@openrin/server/task-manager";
import { enqueueTask } from "@openrin/server/task-queue";
import { captureEntryWrites } from "../provenance.ts";
import { RERENDER_STALE_TASK, rerenderStaleBatch } from "./stale-renders-worker.ts";

const DEFAULT_RERENDER_BATCH_SIZE = 10;
const MIN_RERENDER_BATCH_SIZE = 1;
const MAX_RERENDER_BATCH_SIZE = 25;

export function assertCanManageEntries(role: Parameters<typeof hasPermission>[0]): void {
  if (!hasPermission(role, "entries:manage:any") && !hasPermission(role, "entries:manage:own")) {
    throw new AppError("FORBIDDEN", 403, "entries.insufficientPermission");
  }
}

export function createStaleRendersRouter(
  getMarkdownHooks?: () => MarkdownPluginHooks | undefined,
): Router<ServerEnv> {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    const user = c.get("user")!;
    assertCanManageEntries(user.role);

    const rawTargetVersion = Number.parseInt(c.req.query("targetVersion") ?? "", 10);
    const targetVersion =
      Number.isFinite(rawTargetVersion) && rawTargetVersion >= RENDER_VERSION
        ? Math.min(rawTargetVersion, 10000)
        : RENDER_VERSION;

    const summaryOnly = c.req.query("summaryOnly") === "1" || c.req.query("summaryOnly") === "true";
    const db = c.get("db");
    const isAny = hasPermission(user.role, "entries:manage:any");

    if (summaryOnly) {
      const aggQuery = isAny
        ? sql`SELECT COUNT(*) AS cnt, MIN(render_version) AS min_ver FROM entry_translations WHERE render_version < ${targetVersion}`
        : sql`SELECT COUNT(*) AS cnt, MIN(t.render_version) AS min_ver FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ${targetVersion} AND e.author_id = ${user.id}`;
      const aggRows = await queryAll<{ cnt: number; min_ver: number | null }>(db, aggQuery);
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
      } satisfies StaleRendersResponse);
    }

    const rawLimit = Number.parseInt(c.req.query("limit") ?? "", 10);
    const rawOffset = Number.parseInt(c.req.query("offset") ?? "", 10);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    const limitClause = sql` LIMIT ${limit} OFFSET ${offset}`;

    const authorFilter = isAny ? sql`` : sql` AND e.author_id = ${user.id}`;
    const cols = sql`e.id AS entry_id, e.slug, t.locale, t.title, t.content_md, t.render_version, t.render_mode`;
    const fromJoin = sql`FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id`;
    const rows = await queryAll<{
      entry_id: number;
      slug: string;
      locale: string;
      title: string;
      content_md?: string;
      render_version: number;
      render_mode: string;
    }>(
      db,
      sql`SELECT ${cols} ${fromJoin} WHERE t.render_version < ${targetVersion}${authorFilter} ORDER BY e.id ASC, t.locale ASC${limitClause}`,
    );

    const items: StaleRenderItemDTO[] = rows.map((r) => ({
      entryId: r.entry_id,
      slug: r.slug,
      locale: r.locale as SupportedLocale,
      title: r.title,
      contentMd: r.content_md ?? "",
      renderVersion: r.render_version,
      renderMode: r.render_mode as StaleRenderItemDTO["renderMode"],
    }));

    const payload: StaleRendersResponse = {
      items,
      currentRenderVersion: targetVersion,
      outdatedCount: items.length,
      minCachedVersion: items.length > 0 ? Math.min(...items.map((i) => i.renderVersion)) : null,
    };

    return c.json(payload);
  });

  app.post("/rerender", async (c) => {
    const user = c.get("user")!;
    assertCanManageEntries(user.role);

    let rawBody: unknown = {};
    try {
      const text = await c.req.text();
      if (text.trim().length > 0) {
        rawBody = JSON.parse(text);
      }
    } catch {
      return validationErrorResponse(c, "entries.invalidRenderPayload", [
        { message: "Invalid JSON body" },
      ]);
    }
    const parsed = v.safeParse(RerenderStaleEntriesSchema, rawBody);
    if (!parsed.success) {
      return validationErrorResponse(c, "entries.invalidRenderPayload", parsed.issues);
    }
    const input: RerenderStaleEntriesInput = parsed.output;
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
    const forceMirrorFull =
      typeof rawBody === "object" &&
      rawBody !== null &&
      (rawBody as { forceMirrorFull?: unknown }).forceMirrorFull === true;

    const db = c.get("db");
    const isAny = hasPermission(user.role, "entries:manage:any");
    const wantBackground =
      c.req.query("background") === "1" || c.req.query("background") === "true";

    if (wantBackground && resolveTaskQueue(c.env)) {
      const countRow = isAny
        ? await db
            .prepare("SELECT COUNT(*) AS cnt FROM entry_translations WHERE render_version < ?")
            .bind(targetVersion)
            .first<{ cnt?: number }>()
        : await db
            .prepare(
              "SELECT COUNT(*) AS cnt FROM entry_translations t INNER JOIN entries e ON t.entry_id = e.id WHERE t.render_version < ? AND e.author_id = ?",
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
        });
      }
      const dedupeKey = isAny ? RERENDER_STALE_TASK : `${RERENDER_STALE_TASK}:${user.id}`;
      const job = await createBackgroundJob(c.get("rawDb"), {
        type: RERENDER_STALE_TASK,
        pluginId: "entries",
        title: "adminEntries.taskRerenderStale",
        permission: isAny ? "entries:manage:any" : "entries:manage:own",
        createdBy: user.id,
        dedupeKey,
        total,
        status: "queued",
        supersedeActive: true,
      });
      try {
        await enqueueTask(c.env, {
          type: RERENDER_STALE_TASK,
          data: {
            targetVersion,
            batchSize,
            ...(isAny ? {} : { authorId: user.id }),
            hadPublished: false,
            ...(isAny && forceMirrorFull ? { forceMirrorFull: true } : {}),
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
        },
        202,
      );
    }

    const finishWrites = captureEntryWrites(c.get("writeProvenance"));
    let result: Awaited<ReturnType<typeof rerenderStaleBatch>>;
    try {
      result = await rerenderStaleBatch(db, {
        targetVersion,
        batchSize,
        authorId: isAny ? undefined : user.id,
        markdownHooks: getMarkdownHooks?.(),
      });
      finishWrites(result.affectedIds, result.publishedIds, result.listedIds);
    } catch (err) {
      finishWrites([], [], []);
      throw err;
    }
    if (result.ftsRows.length > 0) {
      const host = c.get("pluginHost");
      if (host) {
        await host.kernel.events.parallel("entry:plain-text-updated", {
          db: db as unknown as RinD1Database,
          rows: result.ftsRows,
        });
      }
    }

    const payload: RerenderStaleEntriesResponse = {
      processed: result.processed,
      failed: result.failed,
      remaining: result.remaining,
      currentRenderVersion: targetVersion,
      ...(result.cacheEpoch !== undefined ? { cacheEpoch: result.cacheEpoch } : {}),
    };
    return c.json(payload);
  });

  return app;
}
