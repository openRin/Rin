import type {
  EdgeD1Database,
  EdgeD1PreparedStatement,
  EdgeD1Result,
  EdgeD1Session,
  PluginKvStore,
} from "./types.ts";

/**
 * Kernel infrastructure tables that no plugin may claim or drop.
 */
export const CORE_KERNEL_TABLES: ReadonlySet<string> = new Set([
  "d1_migrations",
  "plugin_kv",
  "plugin_tables",
]);

const SAFE_IDENT_RE = /^[a-z_][a-z0-9_]*$/i;
const D1_BOOKMARK_COOKIE = "cf_d1_bookmark";

export function readD1BookmarkFromRequest(req: Request): string | undefined {
  const header = req.headers.get("x-cf-d1-bookmark")?.trim();
  if (header) return header;
  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)cf_d1_bookmark=([^;]+)/);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function createD1BookmarkCookie(bookmark: string, secure = true): string {
  const parts = [
    `${D1_BOOKMARK_COOKIE}=${encodeURIComponent(bookmark)}`,
    "Path=/",
    "Max-Age=10",
    "SameSite=Lax",
    "HttpOnly",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export class EdgeD1Driver {
  private readonly db: EdgeD1Database;

  constructor(db: EdgeD1Database) {
    this.db = db;
  }

  get raw(): EdgeD1Database {
    return this.db;
  }

  session(bookmarkOrConstraint?: string): EdgeD1Session {
    if (this.db.withSession) {
      return this.db.withSession(bookmarkOrConstraint);
    }
    return this.db;
  }

  prepare(sql: string, session?: EdgeD1Session): EdgeD1PreparedStatement {
    return (session ?? this.db).prepare(sql);
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
    session?: EdgeD1Session,
  ): Promise<T[]> {
    const stmt = this.prepare(sql, session).bind(...params);
    const res = await stmt.all<T>();
    return res.results ?? [];
  }

  async first<T = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
    session?: EdgeD1Session,
  ): Promise<T | null> {
    return this.prepare(sql, session)
      .bind(...params)
      .first<T>();
  }

  async scalar<T = number | string | null>(
    sql: string,
    params: readonly unknown[] = [],
    session?: EdgeD1Session,
  ): Promise<T | null> {
    const row = await this.first<Record<string, unknown>>(sql, params, session);
    if (!row) return null;
    const keys = Object.keys(row);
    if (keys.length === 0) return null;
    return (row[keys[0]!] as T) ?? null;
  }

  async exec(
    sql: string,
    params: readonly unknown[] = [],
    session?: EdgeD1Session,
  ): Promise<EdgeD1Result> {
    return this.prepare(sql, session)
      .bind(...params)
      .run();
  }

  async batch<T = Record<string, unknown>>(
    statements: EdgeD1PreparedStatement[],
    session?: EdgeD1Session,
  ): Promise<EdgeD1Result<T>[]> {
    if (statements.length === 0) return [];
    return (session ?? this.db).batch<T>(statements);
  }

  async registerTable(pluginId: string, tableName: string): Promise<string> {
    if (!SAFE_IDENT_RE.test(tableName) || CORE_KERNEL_TABLES.has(tableName)) {
      throw new Error(`Invalid or protected table name "${tableName}" for plugin "${pluginId}"`);
    }
    const existing = await this.first<{ plugin_id: string }>(
      "SELECT plugin_id FROM plugin_tables WHERE table_name = ? LIMIT 1",
      [tableName],
    );
    if (existing && existing.plugin_id !== pluginId) {
      throw new Error(`Table "${tableName}" is already owned by plugin "${existing.plugin_id}"`);
    }
    await this.exec(
      "INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name, created_at) VALUES (?, ?, ?)",
      [pluginId, tableName, new Date().toISOString()],
    );
    return tableName;
  }

  async isTableOwnedBy(pluginId: string, tableName: string): Promise<boolean> {
    if (!SAFE_IDENT_RE.test(tableName) || CORE_KERNEL_TABLES.has(tableName)) {
      return false;
    }
    const row = await this.first<{ plugin_id: string }>(
      "SELECT plugin_id FROM plugin_tables WHERE table_name = ? LIMIT 1",
      [tableName],
    );
    return row?.plugin_id === pluginId;
  }
}
