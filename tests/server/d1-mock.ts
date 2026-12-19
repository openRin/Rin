import type { Database } from "bun:sqlite";

function isDmlStatement(sql: string): boolean {
  const source = sql.trimStart();
  const trimmed = source.toUpperCase();
  if (
    trimmed.startsWith("INSERT") ||
    trimmed.startsWith("UPDATE") ||
    trimmed.startsWith("DELETE") ||
    trimmed.startsWith("REPLACE")
  ) {
    return true;
  }
  if (!trimmed.startsWith("WITH")) return false;
  // Walk top-level tokens outside parens/strings/comments to classify WITH ... SELECT vs WITH ... DML.
  let depth = 0;
  let i = 4;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === quote) {
          if (source[i + 1] === quote) i += 2;
          else {
            i += 1;
            break;
          }
        } else {
          i += 1;
        }
      }
      continue;
    }
    if (ch === "-" && source[i + 1] === "-") {
      const nl = source.indexOf("\n", i + 2);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ")" && depth > 0) {
      depth -= 1;
      i += 1;
      continue;
    }
    if (depth === 0 && /[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i));
      if (m) {
        const word = m[0].toUpperCase();
        if (word === "SELECT" || word === "VALUES") return false;
        if (word === "INSERT" || word === "UPDATE" || word === "DELETE" || word === "REPLACE") {
          return true;
        }
        i += word.length;
        continue;
      }
    }
    i += 1;
  }
  return false;
}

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
    const isDml = isDmlStatement(this.sql);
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
