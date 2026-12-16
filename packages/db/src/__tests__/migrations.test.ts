import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  applyPendingMigrations,
  getMigrationStatus,
  isMissingSchemaError,
  splitSqlStatements,
} from "../migrations.ts";
import { BUNDLED_MIGRATIONS } from "../migrations-manifest.ts";

function createSqliteD1Adapter(sqlite: Database): D1Database {
  const wrapStmt = (query: string, params: unknown[] = []) => {
    const stmt = {
      bind(...nextParams: unknown[]) {
        return wrapStmt(query, nextParams);
      },
      async first<T = unknown>(colName?: string): Promise<T | null> {
        const row = sqlite.query(query).get(...(params as [])) as Record<string, unknown> | null;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async all<T = unknown>() {
        const results = sqlite.query(query).all(...(params as [])) as T[];
        return { success: true, results, meta: {} } as D1Result<T>;
      },
      async run() {
        sqlite.query(query).run(...(params as []));
        return { success: true, results: [], meta: {} } as unknown as D1Result;
      },
    };
    return stmt as unknown as D1PreparedStatement;
  };

  return {
    prepare(query: string) {
      return wrapStmt(query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const results: D1Result<T>[] = [];
      sqlite.exec("BEGIN");
      try {
        for (const s of statements) {
          results.push((await s.all<T>()) as D1Result<T>);
        }
        sqlite.exec("COMMIT");
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
      return results;
    },
  } as unknown as D1Database;
}

describe("@openrin/db lazy migrations", () => {
  test("BUNDLED_MIGRATIONS matches packages/db/migrations/*.sql verbatim", () => {
    const migrationsDir = resolve(import.meta.dir, "../../migrations");
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    expect(BUNDLED_MIGRATIONS.map((m) => m.name)).toEqual(files);
    for (const file of files) {
      const raw = readFileSync(resolve(migrationsDir, file), "utf8");
      const entry = BUNDLED_MIGRATIONS.find((m) => m.name === file);
      expect(entry?.sql).toBe(raw);
    }
  });

  test("splitSqlStatements preserves quoted semicolons and strips line comments", () => {
    const stmts = splitSqlStatements(`
      -- comment ; ignored
      CREATE TABLE a (x TEXT DEFAULT 'a;b');
      INSERT INTO a VALUES ('-- not a comment');
    `);
    expect(stmts).toHaveLength(2);
    expect(stmts[0]).toContain("DEFAULT 'a;b'");
    expect(stmts[1]).toContain("'-- not a comment'");
  });

  test("getMigrationStatus and applyPendingMigrations are idempotent on fresh DB", async () => {
    const sqlite = new Database(":memory:");
    const db = createSqliteD1Adapter(sqlite);

    const before = await getMigrationStatus(db);
    expect(before.applied).toEqual([]);
    expect(before.pending).toHaveLength(BUNDLED_MIGRATIONS.length);
    expect(before.total).toBe(BUNDLED_MIGRATIONS.length);

    const first = await applyPendingMigrations(db);
    expect(first.alreadyApplied).toEqual([]);
    expect(first.applied).toEqual(BUNDLED_MIGRATIONS.map((m) => m.name));
    expect(first.pending).toEqual([]);

    const after = await getMigrationStatus(db);
    expect(after.applied).toEqual(BUNDLED_MIGRATIONS.map((m) => m.name));
    expect(after.pending).toEqual([]);

    const second = await applyPendingMigrations(db);
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toEqual(BUNDLED_MIGRATIONS.map((m) => m.name));

    const tables = sqlite
      .query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);
    expect(tableNames).toContain("d1_migrations");
    expect(tableNames).toContain("users");
    expect(tableNames).toContain("site_settings");
    expect(tableNames).toContain("entries_fts");
    expect(tableNames).toContain("analytics_buckets");
    expect(tableNames).toContain("media_variants");

    expect(isMissingSchemaError(new Error("no such table: site_settings"))).toBe(true);
    expect(isMissingSchemaError(new Error("UNIQUE constraint failed"))).toBe(false);
  });
});
