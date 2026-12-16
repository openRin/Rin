import { Database } from "bun:sqlite";
import type {
  EdgeD1Database,
  EdgeD1PreparedStatement,
  EdgeD1Result,
  EdgeR2Bucket,
  EdgeR2Object,
  EdgeR2ObjectBody,
} from "../drivers/types.ts";
import { EDGE_STATIC_SCHEMA_SQL, type StaticCacheAdapter } from "../static-engine.ts";

export function createTestEdgeD1(): { sqlite: Database; db: EdgeD1Database } {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS plugin_kv (plugin_id TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (plugin_id, key));
    CREATE TABLE IF NOT EXISTS plugin_tables (table_name TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, created_at TEXT NOT NULL);
    ${EDGE_STATIC_SCHEMA_SQL}
  `);

  function makeStmt(sql: string, args: unknown[] = []): EdgeD1PreparedStatement {
    return {
      bind(...values: unknown[]) {
        return makeStmt(sql, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const row = sqlite.query(sql).get(...(args as never[])) as Record<string, unknown> | null;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>(): Promise<EdgeD1Result<T>> {
        const rows = sqlite.query(sql).all(...(args as never[])) as T[];
        return { results: rows, success: true };
      },
      async run<T = Record<string, unknown>>(): Promise<EdgeD1Result<T>> {
        const info = sqlite.query(sql).run(...(args as never[]));
        return {
          results: [],
          success: true,
          meta: {
            changes: info.changes,
            last_row_id: Number(info.lastInsertRowid),
          },
        };
      },
    };
  }

  const db: EdgeD1Database = {
    prepare(sql: string) {
      return makeStmt(sql);
    },
    async batch<T = Record<string, unknown>>(stmts: EdgeD1PreparedStatement[]) {
      const out: EdgeD1Result<T>[] = [];
      for (const s of stmts) {
        out.push(await s.all<T>());
      }
      return out;
    },
    async exec(sql: string) {
      sqlite.exec(sql);
    },
  };

  return { sqlite, db };
}

export function createMemoryR2(): EdgeR2Bucket & {
  store: Map<string, { body: string; contentType: string; etag: string }>;
} {
  const store = new Map<string, { body: string; contentType: string; etag: string }>();
  return {
    store,
    async put(key, value, options) {
      const body = typeof value === "string" ? value : await new Response(value as BodyInit).text();
      const etag = `etag-${body.length}`;
      store.set(key, {
        body,
        contentType: options?.httpMetadata?.contentType ?? "application/octet-stream",
        etag,
      });
      return { key, size: body.length, etag };
    },
    async get(key): Promise<EdgeR2ObjectBody | null> {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key,
        size: entry.body.length,
        etag: entry.etag,
        httpMetadata: { contentType: entry.contentType },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(entry.body));
            controller.close();
          },
        }),
        async text() {
          return entry.body;
        },
        async arrayBuffer() {
          return new TextEncoder().encode(entry.body).buffer;
        },
        async json<T = unknown>() {
          return JSON.parse(entry.body) as T;
        },
      };
    },
    async head(key): Promise<EdgeR2Object | null> {
      const entry = store.get(key);
      return entry ? { key, size: entry.body.length, etag: entry.etag } : null;
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
    async list(options) {
      const prefix = options?.prefix ?? "";
      const objects = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, v]) => ({ key, size: v.body.length, etag: v.etag }));
      return { objects, truncated: false };
    },
  };
}

export function createMemoryCache(): StaticCacheAdapter & { entries: Map<string, Response> } {
  const entries = new Map<string, Response>();
  return {
    entries,
    async match(req) {
      const res = entries.get(req.url);
      return res ? res.clone() : undefined;
    },
    async put(req, res) {
      entries.set(req.url, res.clone());
    },
    async delete(req) {
      return entries.delete(req.url);
    },
  };
}
