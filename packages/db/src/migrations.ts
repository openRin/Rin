import { BUNDLED_MIGRATIONS, type BundledMigration } from "./migrations-manifest.ts";

export { BUNDLED_MIGRATIONS, type BundledMigration };

import { recordPluginOwnedTables } from "./plugin-storage.ts";

export interface MigrationStatus {
  applied: string[];
  pending: string[];
  total: number;
}

export interface ApplyMigrationsResult {
  applied: string[];
  alreadyApplied: string[];
  pending: string[];
}

export function isMissingSchemaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table/i.test(msg);
}

function isDuplicateColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /duplicate column name/i.test(msg);
}

/**
 * Splits a SQL migration script into executable statements.
 * Strips `--` line comments outside single-quoted string literals and preserves `''` escapes.
 */
export function splitSqlStatements(sqlText: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inLineComment = false;

  for (let i = 0; i < sqlText.length; i++) {
    const ch = sqlText[i]!;
    const next = sqlText[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        current += ch;
      }
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i++;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (ch === "-" && next === "-") {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }

    if (ch === ";") {
      const trimmed = current.trim();
      if (trimmed) {
        statements.push(trimmed);
      }
      current = "";
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail) {
    statements.push(tail);
  }
  return statements;
}

async function readAppliedMigrationNames(db: D1Database): Promise<string[]> {
  try {
    const res = await db
      .prepare("SELECT name FROM d1_migrations ORDER BY id ASC")
      .all<{ name: string }>();
    return (res.results ?? []).map((row) => row.name);
  } catch (err) {
    if (isMissingSchemaError(err)) {
      return [];
    }
    throw err;
  }
}

export async function getMigrationStatus(
  db: D1Database,
  extraMigrations: readonly BundledMigration[] = [],
): Promise<MigrationStatus> {
  const allMigrations = [...BUNDLED_MIGRATIONS, ...extraMigrations];
  const applied = await readAppliedMigrationNames(db);
  const appliedSet = new Set(applied);
  const pending = allMigrations.filter((m) => !appliedSet.has(m.name)).map((m) => m.name);
  return {
    applied,
    pending,
    total: allMigrations.length,
  };
}

export async function applyPendingMigrations(
  db: D1Database,
  extraMigrations: readonly BundledMigration[] = [],
): Promise<ApplyMigrationsResult> {
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
    )
    .run();

  const allMigrations = [...BUNDLED_MIGRATIONS, ...extraMigrations];
  const alreadyApplied = await readAppliedMigrationNames(db);
  const appliedSet = new Set(alreadyApplied);
  const newlyApplied: string[] = [];

  for (const migration of allMigrations) {
    if (appliedSet.has(migration.name)) {
      if (migration.pluginId && migration.ownedTables?.length) {
        await recordPluginOwnedTables(db, migration.pluginId, migration.ownedTables).catch(
          () => {},
        );
      }
      continue;
    }

    const stmts = splitSqlStatements(migration.sql);
    const insertRecord = db
      .prepare("INSERT OR IGNORE INTO d1_migrations (name) VALUES (?)")
      .bind(migration.name);

    try {
      await db.batch([...stmts.map((s) => db.prepare(s)), insertRecord]);
    } catch (err) {
      if (!isDuplicateColumnError(err)) {
        throw err;
      }
      // Legacy DBs may have columns added outside d1_migrations; apply remaining statements idempotently.
      for (const s of stmts) {
        try {
          await db.prepare(s).run();
        } catch (stmtErr) {
          if (!isDuplicateColumnError(stmtErr)) {
            throw stmtErr;
          }
        }
      }
      await insertRecord.run();
    }

    if (migration.pluginId && migration.ownedTables?.length) {
      await recordPluginOwnedTables(db, migration.pluginId, migration.ownedTables).catch(() => {});
    }

    appliedSet.add(migration.name);
    newlyApplied.push(migration.name);
  }

  return {
    applied: newlyApplied,
    alreadyApplied,
    pending: [],
  };
}
