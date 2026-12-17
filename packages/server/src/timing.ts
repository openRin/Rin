import { resolvePrimaryD1 } from "./cf-bindings.ts";
import type { ServerEnv } from "./env.ts";
import type { EnvSpec, MiddlewareHandler, RouterContext } from "./router.ts";

interface TimingEntry {
  name: string;
  dur: number;
  desc?: string;
}

const MAX_D1_DETAIL_SPANS = 12;

function sanitizeToken(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_-]/g, "_");
  return cleaned || "step";
}

function escapeDesc(desc: string): string {
  return desc.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function roundMs(ms: number): number {
  return Math.max(0, Math.round(ms * 10) / 10);
}

interface D1MetaLike {
  served_by_primary?: boolean;
  served_by_region?: string;
  duration?: number;
}

function extractD1Meta(result: unknown): D1MetaLike | null {
  if (!result || typeof result !== "object") return null;
  const candidate = Array.isArray(result) ? result[0] : result;
  if (!candidate || typeof candidate !== "object") return null;
  const meta = (candidate as { meta?: unknown }).meta;
  if (!meta || typeof meta !== "object") return null;
  return meta as D1MetaLike;
}

export function formatD1Meta(result: unknown): string {
  const meta = extractD1Meta(result);
  if (!meta) return "";
  const hasPrimaryFlag = typeof meta.served_by_primary === "boolean";
  const hasRegion = typeof meta.served_by_region === "string" && meta.served_by_region.length > 0;
  const hasDuration =
    typeof meta.duration === "number" && Number.isFinite(meta.duration) && meta.duration > 0;
  if (!hasPrimaryFlag && !hasRegion && !hasDuration) {
    return "";
  }
  const parts: string[] = [];
  if (hasPrimaryFlag || hasRegion) {
    const role = hasPrimaryFlag ? (meta.served_by_primary ? "primary" : "replica") : "d1";
    parts.push(hasRegion ? `${role}/${meta.served_by_region}` : role);
  }
  if (hasDuration) {
    parts.push(`sql=${roundMs(meta.duration!)}ms`);
  }
  return ` [${parts.join(" ")}]`;
}

export function summarizeSql(sql: string): string {
  const trimmed = sql.trim().replace(/\s+/g, " ");
  const verbMatch = /^([A-Za-z]+)/.exec(trimmed);
  const verb = verbMatch ? verbMatch[1]!.toUpperCase() : "SQL";
  const tableMatch = /\b(?:FROM|INTO|UPDATE|JOIN)\s+["`[]?([A-Za-z0-9_]+)["`\]]?/i.exec(trimmed);
  return tableMatch ? `${verb} ${tableMatch[1]}` : verb;
}

export class ServerTiming {
  private readonly startMs = performance.now();
  private readonly entries: TimingEntry[] = [];
  private d1Count = 0;
  private d1TotalMs = 0;

  record(name: string, durMs: number, desc?: string): void {
    this.entries.push({
      name: sanitizeToken(name),
      dur: roundMs(durMs),
      ...(desc ? { desc } : {}),
    });
  }

  start(name: string, desc?: string): (descOverride?: string) => number {
    const t0 = performance.now();
    let ended = false;
    return (descOverride?: string) => {
      if (ended) return 0;
      ended = true;
      const dur = performance.now() - t0;
      this.record(name, dur, descOverride ?? desc);
      return dur;
    };
  }

  async time<T>(name: string, fn: () => Promise<T> | T, desc?: string): Promise<T> {
    const end = this.start(name, desc);
    try {
      return await fn();
    } finally {
      end();
    }
  }

  async timeD1<T>(label: string, fn: () => Promise<T>): Promise<T> {
    const t0 = performance.now();
    let result: unknown;
    try {
      result = await fn();
      return result as T;
    } finally {
      const dur = performance.now() - t0;
      this.d1Count += 1;
      this.d1TotalMs += dur;
      if (this.d1Count <= MAX_D1_DETAIL_SPANS) {
        this.record(`d1_${this.d1Count}`, dur, `${label}${formatD1Meta(result)}`);
      }
    }
  }

  formatHeader(includeTotal = true): string {
    const parts: string[] = [];
    for (const entry of this.entries) {
      let item = `${entry.name};dur=${entry.dur}`;
      if (entry.desc) {
        item += `;desc="${escapeDesc(entry.desc)}"`;
      }
      parts.push(item);
    }
    if (this.d1Count > 0) {
      parts.push(
        `d1;dur=${roundMs(this.d1TotalMs)};desc="${this.d1Count} ${this.d1Count === 1 ? "RTT" : "RTTs"}"`,
      );
    }
    if (includeTotal) {
      parts.push(`total;dur=${roundMs(performance.now() - this.startMs)}`);
    }
    return parts.join(", ");
  }
}

export function wrapD1WithTiming(rawDb: D1Database, timing: ServerTiming): D1Database {
  const rawStmtMap = new WeakMap<object, D1PreparedStatement>();

  function wrapStatement(stmt: D1PreparedStatement, label: string): D1PreparedStatement {
    const wrapped: D1PreparedStatement = {
      bind(...values: unknown[]) {
        const bound = stmt.bind(...values);
        return wrapStatement(bound, label);
      },
      first<T = unknown>(colName?: string): Promise<T | null> {
        return timing.timeD1(label, () =>
          colName !== undefined ? stmt.first<T>(colName) : stmt.first<T>(),
        );
      },
      all<T = Record<string, unknown>>() {
        return timing.timeD1(label, () => stmt.all<T>());
      },
      raw<T = unknown[]>(options?: { columnNames?: boolean }) {
        return timing.timeD1(label, () =>
          options !== undefined
            ? (stmt.raw as (opts: { columnNames?: boolean }) => Promise<T[]>)(options)
            : stmt.raw<T>(),
        ) as ReturnType<D1PreparedStatement["raw"]>;
      },
      run<T = Record<string, unknown>>() {
        return timing.timeD1(label, () => stmt.run<T>());
      },
    } as D1PreparedStatement;

    rawStmtMap.set(wrapped, stmt);
    return wrapped;
  }

  function unwrapBatch(stmts: D1PreparedStatement[]): D1PreparedStatement[] {
    return stmts.map((s) => rawStmtMap.get(s) ?? s);
  }

  function wrapSession(session: D1DatabaseSession): D1DatabaseSession {
    return {
      prepare(query: string) {
        return wrapStatement(session.prepare(query), summarizeSql(query));
      },
      batch<T = unknown>(stmts: D1PreparedStatement[]) {
        return timing.timeD1(`BATCH ${stmts.length}`, () => session.batch<T>(unwrapBatch(stmts)));
      },
      getBookmark() {
        return session.getBookmark();
      },
    } as D1DatabaseSession;
  }

  return {
    prepare(query: string) {
      return wrapStatement(rawDb.prepare(query), summarizeSql(query));
    },
    batch<T = unknown>(stmts: D1PreparedStatement[]) {
      return timing.timeD1(`BATCH ${stmts.length}`, () => rawDb.batch<T>(unwrapBatch(stmts)));
    },
    exec(query: string) {
      return timing.timeD1("EXEC", () => rawDb.exec(query));
    },
    withSession(constraintOrBookmark?: string) {
      return wrapSession(rawDb.withSession(constraintOrBookmark));
    },
    dump() {
      return rawDb.dump();
    },
  } as unknown as D1Database;
}

export function attachServerTimingHeaders(c: RouterContext<EnvSpec>, timing: ServerTiming): void {
  const value = timing.formatHeader(true);
  c.header("Server-Timing", value, { append: true });
  c.header("Timing-Allow-Origin", "*");
}

export const serverTimingMiddleware: MiddlewareHandler<ServerEnv> = async (c, next) => {
  const timing = new ServerTiming();
  c.set("timing", timing);
  const primaryDb = c.env?.DB ?? resolvePrimaryD1(c.env)?.binding;
  if (!primaryDb) {
    attachServerTimingHeaders(c, timing);
    return c.json(
      {
        error: {
          code: "DB_NOT_BOUND",
          message: "No D1 database binding found. Bind a D1 database in Cloudflare Dashboard.",
        },
      },
      503,
    );
  }
  c.set("rawDb", wrapD1WithTiming(primaryDb, timing));
  try {
    await next();
  } finally {
    attachServerTimingHeaders(c, timing);
  }
};
