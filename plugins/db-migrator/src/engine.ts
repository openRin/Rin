import type { RinEnv } from "@openrin/server";
import { resolveAllD1Bindings } from "@openrin/server/bindings";
import { AppError } from "@openrin/server/errors";
import { enqueueTask } from "@openrin/server/task-queue";
import { countTableRows, quoteIdent } from "./schema.ts";
import {
  DB_MIGRATOR_JOB_KEY,
  DB_MIGRATOR_PROBE_KEY,
  type DbMigrationJobDTO,
  TASK_COPY_CHUNK,
  TASK_PREPARE,
  TASK_VERIFY,
} from "./types.ts";

const DDL_CHUNK_SIZE = 8;
const COPY_ROW_LIMIT = 25;
const COPY_PAYLOAD_BUDGET_BYTES = 256 * 1024;
const VERIFY_TABLE_CHUNK = 8;
const STALE_JOB_MS = 3 * 60 * 1000;

function resolveDbByName(env: RinEnv, name: string): D1Database | null {
  return resolveAllD1Bindings(env).find((b) => b.bindingName === name)?.binding ?? null;
}

export async function readMigrationJob(db: D1Database): Promise<DbMigrationJobDTO | null> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(DB_MIGRATOR_JOB_KEY)
      .first<{ value_json?: string }>();
    if (!row?.value_json) return null;
    const job = JSON.parse(row.value_json) as DbMigrationJobDTO;
    if (job.status === "running" && Date.now() - Date.parse(job.updatedAt) > STALE_JOB_MS) {
      return {
        ...job,
        status: "failed",
        phase: "failed",
        error: "Migration job timed out or was interrupted",
        finishedAt: job.updatedAt,
      };
    }
    return job;
  } catch {
    return null;
  }
}

export async function writeMigrationJob(db: D1Database, job: DbMigrationJobDTO): Promise<void> {
  await db
    .prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
    )
    .bind(DB_MIGRATOR_JOB_KEY, JSON.stringify(job), job.updatedAt)
    .run();
}

export async function clearMigrationJob(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM site_settings WHERE key = ?").bind(DB_MIGRATOR_JOB_KEY).run();
}

export async function assertDistinctPhysicalDatabases(
  sourceDb: D1Database,
  targetDb: D1Database,
): Promise<void> {
  const token = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  await sourceDb
    .prepare(
      "INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
    )
    .bind(DB_MIGRATOR_PROBE_KEY, JSON.stringify(token), nowIso)
    .run();

  try {
    const targetHit = await targetDb
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(DB_MIGRATOR_PROBE_KEY)
      .first<{ value_json?: string }>()
      .catch(() => null);
    if (targetHit?.value_json && JSON.parse(targetHit.value_json) === token) {
      throw new AppError("BAD_REQUEST", 400, "dbMigrator.samePhysicalDatabase");
    }
  } finally {
    await sourceDb
      .prepare("DELETE FROM site_settings WHERE key = ?")
      .bind(DB_MIGRATOR_PROBE_KEY)
      .run()
      .catch(() => {});
  }
}

async function failJob(db: D1Database, job: DbMigrationJobDTO, err: unknown): Promise<void> {
  const nowIso = new Date().toISOString();
  await writeMigrationJob(db, {
    ...job,
    status: "failed",
    phase: "failed",
    error: err instanceof Error ? err.message : "Database migration failed",
    updatedAt: nowIso,
    finishedAt: nowIso,
  }).catch(() => {});
}

function estimateRowBytes(row: Record<string, unknown>): number {
  let total = 32;
  for (const val of Object.values(row)) {
    if (typeof val === "string") total += val.length * 2;
    else if (val instanceof ArrayBuffer) total += val.byteLength;
    else total += 16;
  }
  return total;
}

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

export async function handleCopyChunkTask(
  env: RinEnv,
  data: Record<string, unknown>,
  isFinalAttempt: boolean,
): Promise<void> {
  const job = await readMigrationJob(env.DB);
  if (!job || job.status !== "running" || (data.jobId && job.id !== data.jobId)) {
    return;
  }

  try {
    const sourceDb = resolveDbByName(env, job.sourceBinding);
    const targetDb = resolveDbByName(env, job.targetBinding);
    if (!sourceDb || !targetDb) {
      throw new AppError("BAD_REQUEST", 400, "dbMigrator.bindingNotFound", {
        params: { name: !sourceDb ? job.sourceBinding : job.targetBinding },
      });
    }

    let tableIndex = Math.max(0, Number(data.tableIndex ?? 0));
    while (tableIndex < job.tables.length && job.tables[tableIndex]!.sourceRows === 0) {
      tableIndex += 1;
    }

    const nowIso = new Date().toISOString();
    if (tableIndex >= job.tables.length) {
      await writeMigrationJob(env.DB, { ...job, phase: "verifying", updatedAt: nowIso });
      await enqueueTask(env, { type: TASK_VERIFY, data: { jobId: job.id, tableIndex: 0 } });
      return;
    }

    const table = job.tables[tableIndex]!;
    const lastRowId = Math.max(0, Number(data.lastRowId ?? 0));
    const offset = Math.max(0, Number(data.offset ?? 0));
    const quotedTbl = quoteIdent(table.name);
    const colList = table.columns.map(quoteIdent).join(", ");
    const isSiteSettings = table.name === "site_settings";

    let rows: Array<Record<string, unknown>> = [];
    if (table.hasRowId) {
      const sql = isSiteSettings
        ? `SELECT rowid AS __rin_rowid, ${colList} FROM ${quotedTbl} WHERE key NOT IN (?, ?) AND rowid > ? ORDER BY rowid ASC LIMIT ?`
        : `SELECT rowid AS __rin_rowid, ${colList} FROM ${quotedTbl} WHERE rowid > ? ORDER BY rowid ASC LIMIT ?`;
      const res = isSiteSettings
        ? await sourceDb
            .prepare(sql)
            .bind(DB_MIGRATOR_JOB_KEY, DB_MIGRATOR_PROBE_KEY, lastRowId, COPY_ROW_LIMIT)
            .all<Record<string, unknown>>()
        : await sourceDb
            .prepare(sql)
            .bind(lastRowId, COPY_ROW_LIMIT)
            .all<Record<string, unknown>>();
      rows = res.results ?? [];
    } else {
      const orderCols = table.columns[0] ? `ORDER BY ${quoteIdent(table.columns[0])} ASC` : "";
      const sql = isSiteSettings
        ? `SELECT ${colList} FROM ${quotedTbl} WHERE key NOT IN (?, ?) ${orderCols} LIMIT ? OFFSET ?`
        : `SELECT ${colList} FROM ${quotedTbl} ${orderCols} LIMIT ? OFFSET ?`;
      const res = isSiteSettings
        ? await sourceDb
            .prepare(sql)
            .bind(DB_MIGRATOR_JOB_KEY, DB_MIGRATOR_PROBE_KEY, COPY_ROW_LIMIT, offset)
            .all<Record<string, unknown>>()
        : await sourceDb.prepare(sql).bind(COPY_ROW_LIMIT, offset).all<Record<string, unknown>>();
      rows = res.results ?? [];
    }

    const selectedRows: Array<Record<string, unknown>> = [];
    let payloadBytes = 0;
    for (const row of rows) {
      const rowBytes = estimateRowBytes(row);
      if (selectedRows.length > 0 && payloadBytes + rowBytes > COPY_PAYLOAD_BUDGET_BYTES) {
        break;
      }
      selectedRows.push(row);
      payloadBytes += rowBytes;
    }

    if (selectedRows.length > 0) {
      const stmts: D1PreparedStatement[] = [];
      const placeholders = table.columns.map(() => "?").join(", ");
      if (table.isVirtualFts) {
        for (const row of selectedRows) {
          const rid = Number(row.__rin_rowid);
          const vals = table.columns.map((c) => row[c] ?? null);
          stmts.push(targetDb.prepare(`DELETE FROM ${quotedTbl} WHERE rowid = ?`).bind(rid));
          stmts.push(
            targetDb
              .prepare(`INSERT INTO ${quotedTbl} (rowid, ${colList}) VALUES (?, ${placeholders})`)
              .bind(rid, ...vals),
          );
        }
      } else {
        const insertSql = `INSERT OR REPLACE INTO ${quotedTbl} (${colList}) VALUES (${placeholders})`;
        for (const row of selectedRows) {
          stmts.push(targetDb.prepare(insertSql).bind(...table.columns.map((c) => row[c] ?? null)));
        }
      }
      await targetDb.batch(stmts);
    }

    const updatedTables = job.tables.map((t, idx) =>
      idx === tableIndex ? { ...t, copiedRows: t.copiedRows + selectedRows.length } : t,
    );
    const copiedRows = updatedTables.reduce((sum, t) => sum + t.copiedRows, 0);
    const hitEndOfTable = rows.length < COPY_ROW_LIMIT && selectedRows.length === rows.length;

    if (!hitEndOfTable && selectedRows.length > 0) {
      const nextLastRowId = table.hasRowId
        ? Number(selectedRows[selectedRows.length - 1]!.__rin_rowid ?? lastRowId)
        : 0;
      const nextOffset = table.hasRowId ? 0 : offset + selectedRows.length;
      await writeMigrationJob(env.DB, {
        ...job,
        tables: updatedTables,
        copiedRows,
        updatedAt: nowIso,
      });
      await enqueueTask(env, {
        type: TASK_COPY_CHUNK,
        data: { jobId: job.id, tableIndex, lastRowId: nextLastRowId, offset: nextOffset },
      });
      return;
    }

    let nextIdx = tableIndex + 1;
    while (nextIdx < updatedTables.length && updatedTables[nextIdx]!.sourceRows === 0) {
      nextIdx += 1;
    }
    if (nextIdx < updatedTables.length) {
      await writeMigrationJob(env.DB, {
        ...job,
        tables: updatedTables,
        copiedRows,
        updatedAt: nowIso,
      });
      await enqueueTask(env, {
        type: TASK_COPY_CHUNK,
        data: { jobId: job.id, tableIndex: nextIdx, lastRowId: 0, offset: 0 },
      });
      return;
    }

    await writeMigrationJob(env.DB, {
      ...job,
      phase: "verifying",
      tables: updatedTables,
      copiedRows,
      updatedAt: nowIso,
    });
    await enqueueTask(env, { type: TASK_VERIFY, data: { jobId: job.id, tableIndex: 0 } });
  } catch (err) {
    if (isFinalAttempt) {
      await failJob(env.DB, job, err);
      return;
    }
    throw err;
  }
}

export async function handleVerifyTask(
  env: RinEnv,
  data: Record<string, unknown>,
  isFinalAttempt: boolean,
): Promise<void> {
  const job = await readMigrationJob(env.DB);
  if (!job || job.status !== "running" || (data.jobId && job.id !== data.jobId)) {
    return;
  }

  try {
    const sourceDb = resolveDbByName(env, job.sourceBinding);
    const targetDb = resolveDbByName(env, job.targetBinding);
    if (!sourceDb || !targetDb) {
      throw new AppError("BAD_REQUEST", 400, "dbMigrator.bindingNotFound", {
        params: { name: !sourceDb ? job.sourceBinding : job.targetBinding },
      });
    }

    const startIdx = Math.max(0, Number(data.tableIndex ?? 0));
    const endIdx = Math.min(job.tables.length, startIdx + VERIFY_TABLE_CHUNK);
    const updatedTables = [...job.tables];

    for (let i = startIdx; i < endIdx; i += 1) {
      const tbl = updatedTables[i]!;
      const [srcCount, tgtCount] = await Promise.all([
        countTableRows(sourceDb, tbl.name),
        countTableRows(targetDb, tbl.name).catch(() => -1),
      ]);
      updatedTables[i] = {
        ...tbl,
        sourceRows: srcCount,
        targetRows: tgtCount,
        verified: tgtCount === srcCount,
      };
    }

    const nowIso = new Date().toISOString();
    if (endIdx < updatedTables.length) {
      await writeMigrationJob(env.DB, { ...job, tables: updatedTables, updatedAt: nowIso });
      await enqueueTask(env, { type: TASK_VERIFY, data: { jobId: job.id, tableIndex: endIdx } });
      return;
    }

    const allVerified = updatedTables.every((t) => t.verified);
    await writeMigrationJob(env.DB, {
      ...job,
      status: allVerified ? "completed" : "completed_with_warnings",
      phase: allVerified ? "completed" : "completed_with_warnings",
      tables: updatedTables,
      updatedAt: nowIso,
      finishedAt: nowIso,
    });
  } catch (err) {
    if (isFinalAttempt) {
      await failJob(env.DB, job, err);
      return;
    }
    throw err;
  }
}
