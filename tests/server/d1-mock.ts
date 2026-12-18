import type { Database } from "bun:sqlite";

class MockD1PreparedStatement {
  private boundValues: unknown[] = [];

  constructor(
    private readonly db: Database,
    private readonly sql: string,
  ) {}

  bind(...values: unknown[]) {
    this.boundValues = values;
    return this;
  }

  private execAll() {
    const stmt = this.db.prepare(this.sql);
    return stmt.all(...(this.boundValues as [])) as Record<string, unknown>[];
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const rows = this.execAll();
    const row = rows[0];
    if (!row) {
      return null;
    }
    if (colName) {
      return (row[colName] as T) ?? null;
    }
    return row as T;
  }

  async all<T = Record<string, unknown>>() {
    const stmt = this.db.prepare(this.sql);
    const trimmed = this.sql.trimStart().toUpperCase();
    const isDml =
      trimmed.startsWith("INSERT") ||
      trimmed.startsWith("UPDATE") ||
      trimmed.startsWith("DELETE") ||
      trimmed.startsWith("REPLACE") ||
      trimmed.startsWith("WITH");
    const hasReturning = /\bRETURNING\b/i.test(this.sql);

    if (isDml && !hasReturning) {
      const info = stmt.run(...(this.boundValues as []));
      return {
        results: [] as T[],
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: 0,
          rows_written: info.changes,
          last_row_id: Number(info.lastInsertRowid),
          changed_db: info.changes > 0,
          changes: info.changes,
        },
      };
    }

    const results = stmt.all(...(this.boundValues as [])) as T[];
    const changes = isDml
      ? ((this.db.query("SELECT changes() AS c").get() as { c: number } | null)?.c ?? 0)
      : 0;
    return {
      results,
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: results.length,
        rows_written: changes,
        last_row_id: 0,
        changed_db: changes > 0,
        changes,
      },
    };
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const stmt = this.db.prepare(this.sql);
    return stmt.values(...(this.boundValues as [])) as T[];
  }

  async run() {
    const stmt = this.db.prepare(this.sql);
    const info = stmt.run(...(this.boundValues as []));
    return {
      results: [],
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: 0,
        rows_written: info.changes,
        last_row_id: Number(info.lastInsertRowid),
        changed_db: info.changes > 0,
        changes: info.changes,
      },
    };
  }
}

export function createSqliteD1Mock(db: Database): D1Database {
  const base = {
    prepare(query: string) {
      return new MockD1PreparedStatement(db, query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const results: D1Result<T>[] = [];
      for (const stmt of statements) {
        results.push((await stmt.all()) as D1Result<T>);
      }
      return results;
    },
    async exec(query: string) {
      db.exec(query);
      return { count: 1, duration: 0 };
    },
    withSession(_constraintOrBookmark?: string) {
      return {
        prepare: base.prepare,
        batch: base.batch,
        getBookmark: () => "mock-bookmark",
      };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  };
  return base as unknown as D1Database;
}
