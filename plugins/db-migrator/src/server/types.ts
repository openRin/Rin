import * as v from "@openrin/contracts/validate";

export const DB_MIGRATOR_JOB_KEY = "db_migrator.job";
export const DB_MIGRATOR_PROBE_KEY = "db_migrator.probe";

export const TASK_PREPARE = "db-migrator:prepare";
export const TASK_COPY_CHUNK = "db-migrator:copy-chunk";
export const TASK_VERIFY = "db-migrator:verify";

export const StartDbMigrationSchema = v.object({
  sourceBinding: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
  targetBinding: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
  overwriteTarget: v.optional(v.boolean()),
});

export type StartDbMigrationInput = v.InferOutput<typeof StartDbMigrationSchema>;

export type DbMigrationPhase =
  | "idle"
  | "preparing"
  | "copying"
  | "verifying"
  | "completed"
  | "completed_with_warnings"
  | "failed"
  | "cancelled";

export type DbMigrationStatus =
  "running" | "completed" | "completed_with_warnings" | "failed" | "cancelled";

export interface DbBindingSummaryDTO {
  bindingName: string;
  isPrimary: boolean;
  tableCount: number;
  totalRows: number;
}

export interface DbMigrationTablePlan {
  name: string;
  columns: string[];
  hasRowId: boolean;
  isVirtualFts: boolean;
  sourceRows: number;
}

export interface DbMigrationTableProgress extends DbMigrationTablePlan {
  copiedRows: number;
  targetRows: number | null;
  verified: boolean;
}

export interface DbMigrationJobDTO {
  id: string;
  sourceBinding: string;
  targetBinding: string;
  overwriteTarget: boolean;
  status: DbMigrationStatus;
  phase: DbMigrationPhase;
  totalTables: number;
  totalRows: number;
  copiedRows: number;
  ddlStatements: string[];
  dropStatements: string[];
  tables: DbMigrationTableProgress[];
  error: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface DbMigratorStatusResponse {
  bindings: DbBindingSummaryDTO[];
  queueBound: boolean;
  job: DbMigrationJobDTO | null;
}
