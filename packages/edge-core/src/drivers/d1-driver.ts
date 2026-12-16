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
  "static_pages",
  "static_tag_index",
  "static_revalidation_queue",
  "kernel_settings",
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

  kv(pluginId: string): PluginKvStore {
    const driver = this;
    return {
      async get<T = unknown>(key: string): Promise<T | null> {
        const row = await driver.first<{ value_json?: string }>(
          "SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND key = ? LIMIT 1",
          [pluginId, key],
        );
        if (!row?.value_json) return null;
        try {
          return JSON.parse(row.value_json) as T;
        } catch {
          return null;
        }
      },

      async set(key: string, value: unknown): Promise<void> {
        const now = new Date().toISOString();
        await driver.exec(
          "INSERT INTO plugin_kv (plugin_id, key, value_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(plugin_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
          [pluginId, key, JSON.stringify(value), now],
        );
      },

      async delete(key: string): Promise<void> {
        await driver.exec("DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?", [pluginId, key]);
      },

      async list(prefix?: string) {
        const rows = prefix
          ? await driver.query<{ key: string; value_json: string; updated_at: string }>(
              "SELECT key, value_json, updated_at FROM plugin_kv WHERE plugin_id = ? AND key LIKE ? ORDER BY key ASC",
              [pluginId, `${prefix}%`],
            )
          : await driver.query<{ key: string; value_json: string; updated_at: string }>(
              "SELECT key, value_json, updated_at FROM plugin_kv WHERE plugin_id = ? ORDER BY key ASC",
              [pluginId],
            );
        return rows.map((r) => {
          let value: unknown = null;
          try {
            value = JSON.parse(r.value_json);
          } catch {
            value = r.value_json;
          }
          return { key: r.key, value, updatedAt: r.updated_at };
        });
      },
    };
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
      "INSERT INTO plugin_tables (table_name, plugin_id, created_at) VALUES (?, ?, ?) ON CONFLICT(table_name) DO NOTHING",
      [tableName, pluginId, new Date().toISOString()],
    );
    return tableName;
  }

  async listOwnedTables(pluginId: string): Promise<string[]> {
    const rows = await this.query<{ table_name: string }>(
      "SELECT table_name FROM plugin_tables WHERE plugin_id = ? ORDER BY table_name ASC",
      [pluginId],
    );
    return rows
      .map((r) => r.table_name)
      .filter((t) => SAFE_IDENT_RE.test(t) && !CORE_KERNEL_TABLES.has(t));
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

  async purgePlugin(pluginId: string): Promise<{
    droppedTables: string[];
    deletedKvRows: number;
    clearedStaticPages: number;
    clearedMigrations: number;
  }> {
    const tables = await this.listOwnedTables(pluginId);
    const droppedTables: string[] = [];
    for (const table of tables) {
      await this.exec(`DROP TABLE IF EXISTS "${table}"`);
      droppedTables.push(table);
    }

    await this.exec("DELETE FROM plugin_tables WHERE plugin_id = ?", [pluginId]);
    const kvRes = await this.exec("DELETE FROM plugin_kv WHERE plugin_id = ?", [pluginId]);
    const migRes = await this.exec("DELETE FROM d1_migrations WHERE name LIKE ?", [
      `plugin:${pluginId}:%`,
    ]);

    let clearedStaticPages = 0;
    try {
      const spRes = await this.exec("DELETE FROM static_pages WHERE plugin_id = ?", [pluginId]);
      await this.exec("DELETE FROM static_tag_index WHERE plugin_id = ?", [pluginId]);
      await this.exec("DELETE FROM static_revalidation_queue WHERE plugin_id = ?", [pluginId]);
      clearedStaticPages = Number(spRes.meta?.changes ?? 0);
    } catch {
      // Static tables may not exist in minimal unit test DBs
    }

    return {
      droppedTables,
      deletedKvRows: Number(kvRes.meta?.changes ?? 0),
      clearedStaticPages,
      clearedMigrations: Number(migRes.meta?.changes ?? 0),
    };
  }
}
