import type { InferOutput } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { resolveAllD1Bindings, resolveTaskQueue } from "@openrin/server/bindings";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { enqueueTask, requireTaskQueue } from "@openrin/server/task-queue";
import {
  assertDistinctPhysicalDatabases,
  clearMigrationJob,
  readMigrationJob,
  writeMigrationJob,
} from "./engine.ts";
import { introspectDatabase, summarizeBinding } from "./schema.ts";
import {
  type DbBindingSummaryDTO,
  type DbMigrationJobDTO,
  type DbMigratorStatusResponse,
  StartDbMigrationSchema,
  TASK_PREPARE,
} from "./types.ts";

export function createDbMigratorRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", cacheScopeMiddleware("none"));
  app.use("*", requirePermission("site:manage"));

  app.get("/status", async (c) => {
    const detected = resolveAllD1Bindings(c.env);
    const light = c.req.query("light") === "1" || c.req.query("light") === "true";

    const [bindings, job] = await Promise.all([
      light
        ? Promise.resolve(
            detected.map(
              (item): DbBindingSummaryDTO => ({
                bindingName: item.bindingName,
                isPrimary: item.isPrimary,
                tableCount: -1,
                totalRows: -1,
              }),
            ),
          )
        : Promise.all(
            detected.map(async (item) => {
              const summary = await summarizeBinding(item.binding).catch(() => ({
                tableCount: 0,
                totalRows: 0,
              }));
              return {
                bindingName: item.bindingName,
                isPrimary: item.isPrimary,
                tableCount: summary.tableCount,
                totalRows: summary.totalRows,
              };
            }),
          ),
      readMigrationJob(c.get("rawDb")),
    ]);

    return c.json({
      bindings,
      queueBound: Boolean(resolveTaskQueue(c.env)),
      job,
    } satisfies DbMigratorStatusResponse);
  });

  app.post(
    "/start",
    validateJson(StartDbMigrationSchema, "dbMigrator.invalidPayload"),
    async (c) => {
      requireTaskQueue(c.env);
      const input = c.req.valid<InferOutput<typeof StartDbMigrationSchema>>("json");
      const detected = resolveAllD1Bindings(c.env);
      if (detected.length < 2) {
        throw new AppError("BAD_REQUEST", 400, "dbMigrator.needTwoDatabases");
      }
      if (input.sourceBinding === input.targetBinding) {
        throw new AppError("BAD_REQUEST", 400, "dbMigrator.sameBinding");
      }

      const source = detected.find((b) => b.bindingName === input.sourceBinding);
      if (!source) {
        throw new AppError("BAD_REQUEST", 400, "dbMigrator.bindingNotFound", {
          params: { name: input.sourceBinding },
        });
      }
      const target = detected.find((b) => b.bindingName === input.targetBinding);
      if (!target) {
        throw new AppError("BAD_REQUEST", 400, "dbMigrator.bindingNotFound", {
          params: { name: input.targetBinding },
        });
      }

      const existingJob = await readMigrationJob(c.get("rawDb"));
      if (existingJob?.status === "running") {
        throw new AppError("CONFLICT", 409, "dbMigrator.jobAlreadyRunning");
      }

      await assertDistinctPhysicalDatabases(source.binding, target.binding);

      const targetSummary = await summarizeBinding(target.binding);
      const overwriteTarget = Boolean(input.overwriteTarget);
      if ((targetSummary.tableCount > 0 || targetSummary.totalRows > 0) && !overwriteTarget) {
        throw new AppError("CONFLICT", 409, "dbMigrator.targetNotEmpty");
      }

      const [sourceSchema, targetSchema] = await Promise.all([
        introspectDatabase(source.binding),
        overwriteTarget ? introspectDatabase(target.binding) : Promise.resolve(null),
      ]);

      const nowIso = new Date().toISOString();
      const job: DbMigrationJobDTO = {
        id: crypto.randomUUID(),
        sourceBinding: source.bindingName,
        targetBinding: target.bindingName,
        overwriteTarget,
        status: "running",
        phase: "preparing",
        totalTables: sourceSchema.tables.length,
        totalRows: sourceSchema.totalRows,
        copiedRows: 0,
        ddlStatements: sourceSchema.ddlStatements,
        dropStatements: targetSchema?.dropStatements ?? sourceSchema.dropStatements,
        tables: sourceSchema.tables.map((t) => ({
          ...t,
          copiedRows: 0,
          targetRows: null,
          verified: false,
        })),
        error: null,
        startedAt: nowIso,
        updatedAt: nowIso,
        finishedAt: null,
      };

      await writeMigrationJob(c.get("rawDb"), job);
      await enqueueTask(c.env, {
        type: TASK_PREPARE,
        data: { jobId: job.id, stepIndex: 0 },
      });

      return c.json({ ok: true, job }, 202);
    },
  );

  app.post("/cancel", async (c) => {
    const rawDb = c.get("rawDb");
    const job = await readMigrationJob(rawDb);
    if (!job || job.status !== "running") {
      return c.json({ ok: true, job });
    }
    const nowIso = new Date().toISOString();
    const cancelled: DbMigrationJobDTO = {
      ...job,
      status: "cancelled",
      phase: "cancelled",
      updatedAt: nowIso,
      finishedAt: nowIso,
    };
    await writeMigrationJob(rawDb, cancelled);
    return c.json({ ok: true, job: cancelled });
  });

  app.delete("/job", async (c) => {
    const rawDb = c.get("rawDb");
    const job = await readMigrationJob(rawDb);
    if (job?.status === "running") {
      throw new AppError("CONFLICT", 409, "dbMigrator.jobAlreadyRunning");
    }
    await clearMigrationJob(rawDb);
    return c.json({ ok: true });
  });

  return app;
}
