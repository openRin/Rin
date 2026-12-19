/// <reference types="bun" />
/// <reference types="@cloudflare/workers-types" />
import type { Database } from "bun:sqlite";

export interface Prng {
  next(): number;
  int(min: number, maxInclusive: number): number;
  pick<T>(items: readonly T[]): T;
  chance(probability: number): boolean;
  zipf(n: number, exponent?: number): number;
}

/** Deterministic Mulberry32 PRNG for reproducible skewed stress datasets. */
export function createPrng(seed = 0x5f3759df): Prng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min: number, maxInclusive: number): number {
      return min + Math.floor(next() * (maxInclusive - min + 1));
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(next() * items.length)]!;
    },
    chance(probability: number): boolean {
      return next() < probability;
    },
    zipf(n: number, exponent = 1.25): number {
      const u = Math.max(next(), 1e-9);
      const rank = Math.floor(u ** (-1 / exponent)) - 1;
      return Math.min(n - 1, Math.max(0, rank));
    },
  };
}

export interface InstrumentedStats {
  rtts: number;
  queries: number;
  rowsRead: number;
  rowsWritten: number;
  wireBytes: number;
  sqlLog: string[];
  queryDurationsMs: number[];
}

export function createEmptyStats(): InstrumentedStats {
  return {
    rtts: 0,
    queries: 0,
    rowsRead: 0,
    rowsWritten: 0,
    wireBytes: 0,
    sqlLog: [],
    queryDurationsMs: [],
  };
}

function measureWireBytes(payload: unknown): number {
  return Buffer.byteLength(JSON.stringify(payload), "utf8");
}

function isDmlStatement(sql: string): boolean {
  const source = sql.trimStart();
  const upper = source.toUpperCase();
  if (
    upper.startsWith("INSERT") ||
    upper.startsWith("UPDATE") ||
    upper.startsWith("DELETE") ||
    upper.startsWith("REPLACE")
  ) {
    return true;
  }
  if (!upper.startsWith("WITH")) return false;
  let depth = 0;
  let i = 4;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "'" || ch === '"') {
      i += 1;
      while (i < source.length) {
        if (source[i] === ch) {
          if (source[i + 1] === ch) i += 2;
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
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i));
      if (match) {
        const word = match[0].toUpperCase();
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

class InstrumentedPreparedStatement {
  private boundValues: unknown[] = [];

  constructor(
    private readonly db: Database,
    private readonly stats: InstrumentedStats,
    private readonly sql: string,
  ) {}

  bind(...values: unknown[]) {
    this.boundValues = values;
    return this;
  }

  private execQuery<T>(inBatch: boolean): D1Result<T> {
    if (!inBatch) this.stats.rtts += 1;
    this.stats.queries += 1;
    this.stats.sqlLog.push(this.sql);

    const start = performance.now();
    const stmt = this.db.prepare(this.sql);
    try {
      const isDml = isDmlStatement(this.sql);
      const hasReturning = /\bRETURNING\b/i.test(this.sql);

      if (isDml && !hasReturning) {
        const info = stmt.run(...(this.boundValues as []));
        const duration = performance.now() - start;
        this.stats.queryDurationsMs.push(duration);
        this.stats.rowsWritten += info.changes;
        return {
          results: [] as T[],
          success: true,
          meta: {
            duration,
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
      const duration = performance.now() - start;
      const changes = isDml
        ? ((this.db.query("SELECT changes() AS c").get() as { c: number } | null)?.c ?? 0)
        : 0;
      this.stats.queryDurationsMs.push(duration);
      this.stats.rowsRead += results.length;
      this.stats.rowsWritten += changes;
      this.stats.wireBytes += measureWireBytes(results);
      return {
        results,
        success: true,
        meta: {
          duration,
          size_after: 0,
          rows_read: results.length,
          rows_written: changes,
          last_row_id: 0,
          changed_db: changes > 0,
          changes,
        },
      };
    } finally {
      stmt.finalize();
    }
  }

  execInBatch<T>(): D1Result<T> {
    return this.execQuery<T>(true);
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const res = this.execQuery<Record<string, unknown>>(false);
    const row = res.results[0];
    if (!row) return null;
    if (colName) return (row[colName] as T) ?? null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.execQuery<T>(false);
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    this.stats.rtts += 1;
    this.stats.queries += 1;
    this.stats.sqlLog.push(this.sql);
    const start = performance.now();
    const stmt = this.db.prepare(this.sql);
    try {
      const values = stmt.values(...(this.boundValues as [])) as T[];
      this.stats.queryDurationsMs.push(performance.now() - start);
      this.stats.rowsRead += values.length;
      this.stats.wireBytes += measureWireBytes(values);
      return values;
    } finally {
      stmt.finalize();
    }
  }

  async run(): Promise<D1Result<unknown>> {
    return this.execQuery(false);
  }
}

export interface InstrumentedD1Handle {
  d1: D1Database;
  stats: InstrumentedStats;
  resetStats(): void;
}

export function createInstrumentedD1(db: Database): InstrumentedD1Handle {
  const stats = createEmptyStats();
  const base = {
    prepare(query: string) {
      return new InstrumentedPreparedStatement(db, stats, query);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      stats.rtts += 1;
      const results: D1Result<T>[] = [];
      for (const stmt of statements) {
        results.push((stmt as unknown as InstrumentedPreparedStatement).execInBatch<T>());
      }
      return results;
    },
    async exec(query: string) {
      stats.rtts += 1;
      stats.queries += 1;
      stats.sqlLog.push(query);
      const start = performance.now();
      db.exec(query);
      const duration = performance.now() - start;
      stats.queryDurationsMs.push(duration);
      return { count: 1, duration };
    },
    withSession(_constraintOrBookmark?: string) {
      return {
        prepare: base.prepare,
        batch: base.batch,
        getBookmark: () => "stress-bookmark",
      };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  };
  return {
    d1: base as unknown as D1Database,
    stats,
    resetStats() {
      stats.rtts = 0;
      stats.queries = 0;
      stats.rowsRead = 0;
      stats.rowsWritten = 0;
      stats.wireBytes = 0;
      stats.sqlLog.length = 0;
      stats.queryDurationsMs.length = 0;
    },
  };
}

export function explainPlan(
  db: Database,
  sql: string,
  params: ReadonlyArray<string | number | null> = [],
): string[] {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as [])) as Array<{
    detail: string;
  }>;
  return rows.map((r) => r.detail);
}

export interface StressContext {
  db: Database;
  d1: D1Database;
  stats: InstrumentedStats;
  resetStats(): void;
  nowSec: number;
  nowIso: string;
}

export interface ScenarioResult {
  name: string;
  category: "discovery" | "social" | "media-analytics";
  planOk: boolean;
  planSummary: string;
  rtts: number;
  queries: number;
  wireBytes: number;
  latencyMs: number;
  passed: boolean;
  failures: string[];
  notes: string;
}

export function assertCond(failures: string[], condition: boolean, message: string): void {
  if (!condition) failures.push(message);
}

export function formatKb(bytes: number): string {
  return (bytes / 1024).toFixed(1);
}

export function formatMarkdownSummary(opts: {
  seedMs: number;
  totalMs: number;
  budgetMs: number;
  countsSummary: Record<string, number>;
  results: readonly ScenarioResult[];
}): string {
  const passedCount = opts.results.filter((r) => r.passed).length;
  const failedCount = opts.results.length - passedCount;
  const lines: string[] = [
    "## Large-Scale SQL Stress Suite Report",
    "",
    `- **Status**: ${failedCount === 0 && opts.totalMs <= opts.budgetMs ? "PASS" : "FAIL"} (${passedCount}/${opts.results.length} scenarios passed)`,
    `- **Seed time**: ${opts.seedMs.toFixed(0)} ms`,
    `- **Total suite runtime**: ${(opts.totalMs / 1000).toFixed(2)} s (budget: ${(opts.budgetMs / 1000).toFixed(0)} s)`,
    `- **Dataset**: ${Object.entries(opts.countsSummary)
      .map(([k, v]) => `\`${k}=${v.toLocaleString("en-US")}\``)
      .join(", ")}`,
    "",
    "| Scenario | Category | Plan | RTT | Queries | Wire KB | Latency ms | Status | Notes |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |",
  ];

  for (const r of opts.results) {
    const safeNotes = (r.failures.length > 0 ? r.failures.join("; ") : r.notes).replaceAll(
      "|",
      "\\|",
    );
    const safePlan = r.planSummary.replaceAll("|", "\\|");
    lines.push(
      `| ${r.name} | ${r.category} | ${r.planOk ? "OK" : "FAIL"} (${safePlan}) | ${r.rtts} | ${r.queries} | ${formatKb(r.wireBytes)} | ${r.latencyMs.toFixed(2)} | ${r.passed ? "PASS" : "FAIL"} | ${safeNotes} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
