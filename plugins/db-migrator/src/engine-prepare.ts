import type { RinEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { enqueueTask } from "@openrin/server/task-queue";
import { failJob, readMigrationJob, resolveDbByName, writeMigrationJob } from "./engine-job.ts";
import { TASK_COPY_CHUNK, TASK_PREPARE, TASK_VERIFY } from "./types.ts";

const DDL_CHUNK_SIZE = 8;

export async function handlePrepareTask(
  env: RinEnv,
  data: Record<string, unknown>,
  isFinalAttempt: boolean,
): Promise<void> {
  const job = await readMigrationJob(env.DB);
  if (!job || job.status !== "running" || (data.jobId && job.id !== data.jobId)) {
    return;
  }

  try {
    const targetDb = resolveDbByName(env, job.targetBinding);
    if (!targetDb) {
      throw new AppError("BAD_REQUEST", 400, "dbMigrator.bindingNotFound", {
        params: { name: job.targetBinding },
      });
    }

    const phaseStep = Number(data.stepIndex ?? 0);
    const allSteps = job.overwriteTarget
      ? [...job.dropStatements, ...job.ddlStatements]
      : job.ddlStatements;

    const slice = allSteps.slice(phaseStep, phaseStep + DDL_CHUNK_SIZE);
    if (slice.length > 0) {
      const stmts = slice.map((sql) => targetDb.prepare(sql));
      if (stmts.length === 1) await stmts[0]!.run();
      else await targetDb.batch(stmts);
    }

    const nextStep = phaseStep + slice.length;
    const nowIso = new Date().toISOString();
    if (nextStep < allSteps.length) {
      await writeMigrationJob(env.DB, { ...job, updatedAt: nowIso });
      await enqueueTask(env, {
        type: TASK_PREPARE,
        data: { jobId: job.id, stepIndex: nextStep },
      });
      return;
    }

    const firstNonEmptyIdx = job.tables.findIndex((t) => t.sourceRows > 0);
    if (firstNonEmptyIdx === -1) {
      await writeMigrationJob(env.DB, { ...job, phase: "verifying", updatedAt: nowIso });
      await enqueueTask(env, { type: TASK_VERIFY, data: { jobId: job.id, tableIndex: 0 } });
      return;
    }

    await writeMigrationJob(env.DB, { ...job, phase: "copying", updatedAt: nowIso });
    await enqueueTask(env, {
      type: TASK_COPY_CHUNK,
      data: { jobId: job.id, tableIndex: firstNonEmptyIdx, lastRowId: 0, offset: 0 },
    });
  } catch (err) {
    if (isFinalAttempt) {
      await failJob(env.DB, job, err);
      return;
    }
    throw err;
  }
}
