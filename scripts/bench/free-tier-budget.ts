import { Database } from "bun:sqlite";
import { SETTING_KEYS } from "@openrin/core";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { sha256Hex } from "@openrin/server/crypto";
import {
  createWriteProvenanceTracker,
  lookupAffectedPages,
  snapshotWriteProvenance,
  wrapD1ForWriteTrace,
} from "@openrin/server/input-provenance";
import { pruneOldJobs, reapStaleJobs } from "@openrin/server/task-manager";
import { createWorkerHandler } from "@openrin/web-host";
import { API_AOT_DISPATCH } from "../../.rin/generated/api-dispatch.ts";
import { BUNDLED_FEATURE_MANIFESTS } from "../../.rin/generated/feature-manifests.ts";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../.rin/generated/plugin-migrations.ts";
import { BUNDLED_SERVER_PLUGINS, FORCED_MODULE_IDS } from "../../.rin/generated/server-plugins.ts";
import {
  BUNDLED_SSR_PLUGINS,
  BUNDLED_THEME_METADATA_LIST,
  BUNDLED_THEMES,
} from "../../.rin/generated/ssr-plugins.ts";
import { hooks as blogWorkerHooks } from "../../packages/preset-blog/src/worker-hooks.ts";
import { handleMirrorAfterApiMutation } from "../../plugins/r2-mirror/src/server/mirror-hooks.ts";
import { createSqliteD1Mock } from "../../tests/server/d1-mock.ts";
import {
  computeLatencyStats,
  type FreeTierBudgetReport,
  type FreeTierResourceEntry,
  type FreeTierResourceId,
  type FreeTierResourceStatus,
  type FreeTierScenarioEntry,
  type FreeTierWorkloadProfile,
} from "./types.ts";

export const FREE_TIER_LIMITS = {
  d1_rows_written: 100_000,
  d1_rows_read: 5_000_000,
  d1_storage_bytes: 5 * 1024 * 1024 * 1024,
  worker_requests: 100_000,
  worker_cpu_p95_ms: 10,
  r2_storage_bytes: 10 * 1024 * 1024 * 1024,
  r2_class_a_ops: 33_333, // ~1M / 30 days
  r2_class_b_ops: 333_333, // ~10M / 30 days
  queue_ops: 10_000, // 10,000 ops/day on Cloudflare Queues Free plan
} as const satisfies Record<FreeTierResourceId, number>;

export const DEFAULT_WORKLOAD_PROFILE: FreeTierWorkloadProfile = {
  publishedPosts: 30,
  locales: 2,
  pages: 4,
  tags: 20,
  comments: 40,
  moments: 10,
  friends: 8,
  mediaAssets: 25,
  mediaAssetAvgBytes: 150 * 1024,
  edgeHitsPerDay: 1_520,
  edgeMissesPerDay: 380,
  visitsPerDay: 2_000,
};

function classifyUsageStatus(usagePct: number): FreeTierResourceStatus {
  if (usagePct >= 80) return "critical";
  if (usagePct >= 50) return "warn";
  return "ok";
}

function safeTableIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Dynamically calculates Cloudflare D1 write amplification per table from SQLite schema:
 * - Standard rowid table: 1 (table B-tree) + indexCount (each index B-tree updated per row)
 * - WITHOUT ROWID table: max(1, indexCount) (primary key IS the clustered B-tree)
 * - Virtual tables (e.g. FTS5): conservative 1
 */
export function computeTableWriteMultipliers(sqlite: Database): Record<string, number> {
  const tables = sqlite
    .query("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string; sql: string | null }>;
  const multipliers: Record<string, number> = {};

  for (const tbl of tables) {
    const createSql = (tbl.sql ?? "").toUpperCase();
    if (createSql.startsWith("CREATE VIRTUAL TABLE")) {
      multipliers[tbl.name] = 1;
      continue;
    }
    const isWithoutRowId = /\bWITHOUT\s+ROWID\b/.test(createSql);
    let indexCount = 0;
    try {
      const idxList = sqlite
        .query(`PRAGMA index_list(${safeTableIdent(tbl.name)})`)
        .all() as Array<{
        name: string;
        origin?: string;
      }>;
      // Count all indexes maintained by SQLite (explicit indexes + autoindexes for UNIQUE/PK constraints).
      indexCount = idxList.length;
    } catch {
      indexCount = 0;
    }
    multipliers[tbl.name] = isWithoutRowId ? Math.max(1, indexCount) : Math.max(1, 1 + indexCount);
  }
  return multipliers;
}

const DML_TARGET_RE =
  /^\s*(?:INSERT(?:\s+OR\s+(?:IGNORE|REPLACE|ABORT|FAIL|ROLLBACK))?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+(?:IGNORE|REPLACE|ABORT|FAIL|ROLLBACK))?|DELETE\s+FROM)\s+(?:(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*)))/i;

function extractDmlTable(sql: string): string | null {
  const stripped = sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .trimStart();
  const match = DML_TARGET_RE.exec(stripped);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? match[4] ?? null;
}

interface PlanReadHint {
  fullScanTables: string[];
  hasLimit: boolean;
}

function createBillingD1Instrumentor(sqlite: Database, multipliers: Record<string, number>) {
  const base = createSqliteD1Mock(sqlite);
  let rowsWritten = 0;
  let rowsRead = 0;
  let roundtrips = 0;
  const planCache = new Map<string, PlanReadHint>();
  const rowCountCache = new Map<string, number>();

  const getTableRowCount = (tbl: string): number => {
    const cached = rowCountCache.get(tbl);
    if (cached !== undefined) return cached;
    try {
      const row = sqlite.query(`SELECT COUNT(*) AS c FROM ${safeTableIdent(tbl)}`).get() as {
        c: number;
      } | null;
      const count = Number(row?.c ?? 0);
      rowCountCache.set(tbl, count);
      return count;
    } catch {
      return 0;
    }
  };

  const inspectReadPlan = (sql: string): PlanReadHint => {
    const cached = planCache.get(sql);
    if (cached) return cached;
    const fullScanTables: string[] = [];
    const hasLimit = /\bLIMIT\b/i.test(sql);
    if (/^\s*(?:SELECT|WITH)\b/i.test(sql)) {
      try {
        const plan = sqlite.query(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail?: string }>;
        for (const step of plan) {
          const detail = step.detail ?? "";
          // Full table scan (not an index SEARCH).
          const scanMatch = /\bSCAN\s+(?:TABLE\s+)?([A-Za-z_][A-Za-z0-9_]*)\b/i.exec(detail);
          if (scanMatch?.[1]) {
            fullScanTables.push(scanMatch[1]);
          }
        }
      } catch {
        // Bound params or PRAGMA queries may not explain cleanly without args; fall back to returned rows.
      }
    }
    const hint: PlanReadHint = { fullScanTables, hasLimit };
    planCache.set(sql, hint);
    return hint;
  };

  const accountWrite = (sql: string, changes: number) => {
    if (changes <= 0) return;
    const tbl = extractDmlTable(sql);
    const mult = (tbl ? multipliers[tbl] : undefined) ?? 1;
    rowsWritten += changes * mult;
    if (tbl) rowCountCache.delete(tbl);
  };

  const accountRead = (sql: string, returnedRows: number) => {
    if (!/^\s*(?:SELECT|WITH|PRAGMA)\b/i.test(sql)) return;
    const hint = inspectReadPlan(sql);
    let estimated = returnedRows;
    if (hint.fullScanTables.length > 0 && !hint.hasLimit) {
      let scanEstimate = 0;
      for (const tbl of hint.fullScanTables) {
        scanEstimate += getTableRowCount(tbl);
      }
      estimated = Math.max(estimated, scanEstimate);
    } else if (hint.fullScanTables.length > 0 && hint.hasLimit) {
      // With LIMIT, conservatively count returned rows + 1 when non-empty.
      estimated = Math.max(estimated, returnedRows > 0 ? returnedRows : 1);
    }
    rowsRead += Math.max(returnedRows, estimated);
  };

  const wrapStmt = (rawStmt: D1PreparedStatement, sql: string): D1PreparedStatement =>
    ({
      _raw: rawStmt,
      _sql: sql,
      bind: (...args: unknown[]) => wrapStmt(rawStmt.bind(...args), sql),
      first: async <T = unknown>(col?: string) => {
        roundtrips += 1;
        const result = col ? await rawStmt.first<T>(col) : await rawStmt.first<T>();
        accountRead(sql, result === null ? 0 : 1);
        return result;
      },
      all: async <T = Record<string, unknown>>() => {
        roundtrips += 1;
        const res = await rawStmt.all<T>();
        accountRead(sql, res.results.length);
        accountWrite(sql, res.meta?.changes ?? 0);
        return res;
      },
      run: async () => {
        roundtrips += 1;
        const res = await rawStmt.run();
        accountWrite(sql, res.meta?.changes ?? 0);
        return res;
      },
      raw: async <T = unknown[]>(opts?: { columnNames?: boolean }) => {
        roundtrips += 1;
        const rows = await rawStmt.raw<T>(opts as { columnNames: true });
        accountRead(sql, rows.length);
        return rows;
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare: (sqlStr: string) => wrapStmt(base.prepare(sqlStr), sqlStr),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      roundtrips += 1;
      const results = await base.batch<T>(
        stmts.map((s) => (s as unknown as { _raw?: D1PreparedStatement })._raw ?? s),
      );
      for (let i = 0; i < stmts.length; i += 1) {
        const sql = (stmts[i] as unknown as { _sql?: string })._sql ?? "";
        const res = results[i];
        if (!res) continue;
        accountRead(sql, res.results.length);
        accountWrite(sql, res.meta?.changes ?? 0);
      }
      return results;
    },
    exec: async (sqlStr: string) => {
      roundtrips += 1;
      const res = await base.exec(sqlStr);
      accountWrite(sqlStr, res.count ?? 0);
      return res;
    },
    withSession: () => ({
      prepare: db.prepare,
      batch: db.batch,
      getBookmark: () => "budget-bookmark",
    }),
  };

  return {
    db: db as unknown as D1Database,
    reset() {
      rowsWritten = 0;
      rowsRead = 0;
      roundtrips = 0;
    },
    get rowsWritten() {
      return rowsWritten;
    },
    get rowsRead() {
      return rowsRead;
    },
    get roundtrips() {
      return roundtrips;
    },
    getStorageBytes(): number {
      const pageCount = Number(
        (sqlite.query("PRAGMA page_count").get() as { page_count?: number } | null)?.page_count ??
          0,
      );
      const pageSize = Number(
        (sqlite.query("PRAGMA page_size").get() as { page_size?: number } | null)?.page_size ??
          4096,
      );
      return pageCount * pageSize;
    },
  };
}

interface StoredObject {
  customMetadata?: Record<string, string>;
  bytes: Uint8Array;
  httpMetadata?: R2HTTPMetadata;
  etag: string;
  uploaded: Date;
}

function toBytes(value: unknown): Uint8Array {
  if (value === null || value === undefined) return new Uint8Array(0);
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(0);
}

function createInstrumentedR2(baselineExtraBytes = 0) {
  const objects = new Map<string, StoredObject>();
  let classAOps = 0;
  let classBOps = 0;
  let seq = 0;

  const makeObjectMeta = (key: string, entry: StoredObject) => ({
    key,
    version: entry.etag,
    size: entry.bytes.byteLength,
    etag: entry.etag,
    httpEtag: `"${entry.etag}"`,
    uploaded: entry.uploaded,
    httpMetadata: entry.httpMetadata ?? {},
    customMetadata: entry.customMetadata ?? {},
    checksums: { toJSON: () => ({}) },
    storageClass: "Standard",
    writeHttpMetadata(headers: Headers) {
      if (entry.httpMetadata?.contentType) {
        headers.set("content-type", entry.httpMetadata.contentType);
      }
      if (entry.httpMetadata?.cacheControl) {
        headers.set("cache-control", entry.httpMetadata.cacheControl);
      }
    },
  });

  const bucket = {
    async get(key: string) {
      classBOps += 1;
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        ...makeObjectMeta(key, entry),
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(entry.bytes);
            controller.close();
          },
        }),
        bodyUsed: false,
        async arrayBuffer() {
          return entry.bytes.buffer.slice(
            entry.bytes.byteOffset,
            entry.bytes.byteOffset + entry.bytes.byteLength,
          );
        },
        async bytes() {
          return new Uint8Array(entry.bytes);
        },
        async text() {
          return new TextDecoder().decode(entry.bytes);
        },
        async json<T = unknown>() {
          return JSON.parse(new TextDecoder().decode(entry.bytes)) as T;
        },
        async blob() {
          return new Blob([entry.bytes]);
        },
      };
    },
    async head(key: string) {
      classBOps += 1;
      const entry = objects.get(key);
      if (!entry) return null;
      return makeObjectMeta(key, entry);
    },
    async put(key: string, value: unknown, options?: R2PutOptions) {
      classAOps += 1;
      let bytes: Uint8Array;
      if (value instanceof ReadableStream) {
        bytes = new Uint8Array(await new Response(value).arrayBuffer());
      } else if (value instanceof Blob) {
        bytes = new Uint8Array(await value.arrayBuffer());
      } else {
        bytes = toBytes(value);
      }
      seq += 1;
      const entry: StoredObject = {
        customMetadata: options?.customMetadata,
        bytes,
        httpMetadata:
          options?.httpMetadata && !(options.httpMetadata instanceof Headers)
            ? options.httpMetadata
            : undefined,
        etag: `etag-${seq}`,
        uploaded: new Date(),
      };
      objects.set(key, entry);
      return makeObjectMeta(key, entry);
    },
    async delete(keys: string | string[]) {
      // Cloudflare R2 DeleteObject / DeleteObjects is free (no Class A/B charge).
      if (Array.isArray(keys)) {
        for (const k of keys) objects.delete(k);
      } else {
        objects.delete(keys);
      }
    },
    async list(options?: R2ListOptions) {
      classAOps += 1;
      const prefix = options?.prefix ?? "";
      const limit = options?.limit ?? 1000;
      const matched = [...objects.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, limit)
        .map(([k, v]) => makeObjectMeta(k, v));
      return {
        objects: matched,
        truncated: false,
        delimitedPrefixes: [],
      };
    },
  };

  return {
    bucket: bucket as unknown as R2Bucket,
    // Out-of-band assertions must not charge the simulated Worker for test reads.
    text: (key: string) => new TextDecoder().decode(objects.get(key)?.bytes),
    reset() {
      classAOps = 0;
      classBOps = 0;
    },
    get classAOps() {
      return classAOps;
    },
    get classBOps() {
      return classBOps;
    },
    getStorageBytes(): number {
      let total = baselineExtraBytes;
      for (const obj of objects.values()) total += obj.bytes.byteLength;
      return total;
    },
  };
}

function createExecContext() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      pending.push(Promise.resolve(promise));
    },
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    async flush() {
      while (pending.length > 0) {
        const batch = pending.splice(0, pending.length);
        await Promise.all(batch);
      }
    },
  };
}

interface QueuedEntry {
  body: unknown;
  attempts: number;
}

function createInstrumentedQueue() {
  let messagesSent = 0;
  let seq = 0;
  const pending: QueuedEntry[] = [];
  const queue = {
    async send(body: unknown) {
      messagesSent += 1;
      pending.push({ body, attempts: 1 });
    },
    async sendBatch(batch: ReadonlyArray<{ body: unknown }>) {
      messagesSent += batch.length;
      for (const item of batch) pending.push({ body: item.body, attempts: 1 });
    },
  };
  const drain = async (
    env: never,
    onBatch: (batch: MessageBatch<unknown>, env: never) => Promise<void>,
    maxBatches = 100,
  ) => {
    let batches = 0;
    while (pending.length > 0) {
      batches += 1;
      if (batches > maxBatches) {
        throw new Error(`Queue drain exceeded safety cap (${maxBatches} batches)`);
      }
      const slice = pending.splice(0, 10);
      const messages = slice.map((entry) => {
        seq += 1;
        let retried = false;
        return {
          id: `msg-${seq}`,
          timestamp: new Date(),
          body: entry.body,
          attempts: entry.attempts,
          ack() {},
          retry() {
            if (!retried && entry.attempts < 3) {
              retried = true;
              pending.push({ body: entry.body, attempts: entry.attempts + 1 });
            }
          },
        };
      }) as unknown as Message<unknown>[];
      await onBatch(
        {
          queue: "rin-bench-queue",
          messages,
          ackAll() {},
          retryAll() {
            for (const m of messages) m.retry();
          },
        } as unknown as MessageBatch<unknown>,
        env,
      );
    }
  };
  return {
    queue: queue as unknown as Queue,
    drain,
    reset() {
      messagesSent = 0;
      pending.length = 0;
    },
    // Cloudflare Queues bills 3 operations per message: write + read + delete.
    get queueOps() {
      return messagesSent * 3;
    },
  };
}

function buildRichMarkdown(idx: number, locale: "zh-CN" | "en") {
  const heading = locale === "en" ? `Architecture Note ${idx}` : `架构笔记 ${idx}`;
  const md = [
    `## ${heading}`,
    "Cloudflare Workers daily budget benchmark entry covering D1 write amplification, R2 mirror sync, and analytics compaction.",
    "### Key Details",
    "```ts",
    `export const item${idx} = (n: number) => n * 2;`,
    "```",
    "### Conclusion",
    "Keep steady-state daily resource usage safely below free-tier quotas.",
  ].join("\n\n");
  const html =
    `<h2 id="note-${idx}">${heading}</h2>` +
    "<p>Cloudflare Workers daily budget benchmark entry covering D1 write amplification, R2 mirror sync, and analytics compaction.</p>" +
    '<h3 id="key-details">Key Details</h3>' +
    `<pre><code class="language-ts">export const item${idx} = (n: number) =&gt; n * 2;</code></pre>` +
    '<h3 id="conclusion">Conclusion</h3>' +
    "<p>Keep steady-state daily resource usage safely below free-tier quotas.</p>";
  const toc = JSON.stringify([
    { id: `note-${idx}`, text: heading, depth: 2 },
    { id: "key-details", text: "Key Details", depth: 3 },
    { id: "conclusion", text: "Conclusion", depth: 3 },
  ]);
  const plain = `${heading} Cloudflare Workers daily budget benchmark D1 R2 mirror analytics.`;
  return { md, html, toc, plain };
}

async function seedRealisticBlog(profile: FreeTierWorkloadProfile) {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
  );
  const now = "2026-12-22T00:00:00.000Z";
  for (const m of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) {
    sqlite.exec(m.sql);
    if (m.pluginId && m.ownedTables) {
      for (const tbl of m.ownedTables) {
        sqlite.run(
          "INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name, created_at) VALUES (?, ?, ?)",
          [m.pluginId, tbl, now],
        );
      }
    }
  }

  const token = "rin_pat_budgettoken1234567890";
  const tokenHash = await sha256Hex(token);
  sqlite.run(
    "INSERT INTO users (id, username, display_name, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'admin', 'active', ?, ?)",
    [now, now],
  );
  sqlite.run(
    "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, created_at) VALUES (1, 1, 'budget', ?, 'rin_pat_', ?)",
    [tokenHash, now],
  );

  sqlite.run(
    `INSERT OR REPLACE INTO site_settings (key, value_json, is_public, updated_at)
      VALUES (?, 'true', 1, ?), (?, ?, 1, ?)`,
    [
      SETTING_KEYS.SITE_INITIALIZED,
      now,
      SETTING_KEYS.I18N_CONFIG,
      JSON.stringify({
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        autoDetectLocale: false,
      }),
      now,
    ],
  );

  for (let t = 1; t <= profile.tags; t += 1) {
    sqlite.run("INSERT INTO tags (id, slug, name, created_at) VALUES (?, ?, ?, ?)", [
      t,
      `tag-${t}`,
      `Tag ${t}`,
      now,
    ]);
  }

  // Published posts across zh-CN + en
  for (let i = 1; i <= profile.publishedPosts; i += 1) {
    const pubAt = new Date(Date.UTC(2026, 11, 22, 0, 0, 0) - i * 86_400_000).toISOString();
    sqlite.run(
      "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (?, ?, 'post', 'published', 1, 1, ?, ?, ?)",
      [i, `budget-post-${i}`, pubAt, pubAt, pubAt],
    );
    for (const locale of ["zh-CN", "en"] as const) {
      const { md, html, toc, plain } = buildRichMarkdown(i, locale);
      const title = locale === "en" ? `Budget Benchmark Post ${i}` : `免费额度基准文章 ${i}`;
      sqlite.run(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, toc_json, features_json, render_version, render_mode, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', 2, 'browser-full', ?)",
        [i, locale, title, `Summary for post ${i} (${locale}).`, md, html, plain, toc, pubAt],
      );
      sqlite.run(
        "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, ?, ?, ?, ?)",
        [String(i), locale, title, `Summary for post ${i} (${locale}).`, plain],
      );
    }
    sqlite.run("INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)", [
      i,
      ((i - 1) % profile.tags) + 1,
    ]);
    sqlite.run("INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)", [
      i,
      (i % profile.tags) + 1,
    ]);
  }

  // Standalone pages
  const pageSlugs = ["about", "friends", "now", "privacy"];
  for (let p = 0; p < profile.pages; p += 1) {
    const entryId = profile.publishedPosts + p + 1;
    const slug = pageSlugs[p] ?? `page-${p + 1}`;
    sqlite.run(
      "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (?, ?, 'page', 'published', 1, 1, ?, ?, ?)",
      [entryId, slug, now, now, now],
    );
    for (const locale of ["zh-CN", "en"] as const) {
      const { md, html, toc, plain } = buildRichMarkdown(entryId, locale);
      sqlite.run(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, toc_json, features_json, render_version, render_mode, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', 2, 'browser-full', ?)",
        [entryId, locale, `${slug} (${locale})`, `Page ${slug}`, md, html, plain, toc, now],
      );
    }
  }

  // Comments
  for (let c = 1; c <= profile.comments; c += 1) {
    const entryId = ((c - 1) % profile.publishedPosts) + 1;
    sqlite.run(
      "INSERT INTO comments (entry_id, guest_name, guest_email, content, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'approved', ?, ?)",
      [entryId, `Reader ${c}`, `reader${c}@example.com`, `Great article #${c}!`, now, now],
    );
  }

  // Moments (optional table if plugin migrated)
  try {
    for (let m = 1; m <= profile.moments; m += 1) {
      sqlite.run(
        "INSERT INTO moments (content, rendered_html, visibility, author_id, created_at, updated_at) VALUES (?, ?, 'public', 1, ?, ?)",
        [`Moment #${m}`, `<p>Moment #${m}</p>`, now, now],
      );
    }
  } catch {
    // Plugin schema absent in minimal preset
  }

  // Friends (optional table if plugin migrated)
  try {
    for (let f = 1; f <= profile.friends; f += 1) {
      sqlite.run(
        "INSERT INTO friends (name, url, description, avatar, status, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 'accepted', ?, ?, ?)",
        [
          `Friend ${f}`,
          `https://friend${f}.example.com`,
          `Friend blog ${f}`,
          `https://friend${f}.example.com/avatar.png`,
          f,
          now,
          now,
        ],
      );
    }
  } catch {
    // Plugin schema absent in minimal preset
  }

  // Seed some recent analytics_events for realistic compaction measurement
  try {
    const baseSec = Math.floor(Date.parse(now) / 1000);
    for (let e = 1; e <= 80; e += 1) {
      sqlite.run(
        "INSERT INTO analytics_events (ts, metric, path, region, ip, referer) VALUES (?, 1, ?, 'US', ?, '')",
        [baseSec - e * 30, `/post/budget-post-${(e % 10) + 1}`, `198.51.100.${(e % 200) + 1}`],
      );
    }
  } catch {
    // Plugin schema absent in minimal preset
  }

  // Seed baseline entry_stats so hot-path updates match steady state
  try {
    for (let i = 1; i <= profile.publishedPosts; i += 1) {
      sqlite.run(
        "INSERT OR IGNORE INTO entry_stats (entry_id, pv, hll_data, updated_at) VALUES (?, ?, '', ?)",
        [i, 50 + i, now],
      );
    }
  } catch {
    // Ignore if entry_stats absent
  }

  const worker = createWorkerHandler({
    themes: BUNDLED_THEMES,
    themeMetadata: BUNDLED_THEME_METADATA_LIST,
    serverPlugins: BUNDLED_SERVER_PLUGINS,
    ssrPlugins: BUNDLED_SSR_PLUGINS,
    featureManifests: BUNDLED_FEATURE_MANIFESTS,
    forcedModuleIds: FORCED_MODULE_IDS,
    hooks: blogWorkerHooks,
    aotDispatch: API_AOT_DISPATCH,
  });

  const multipliers = computeTableWriteMultipliers(sqlite);
  const d1 = createBillingD1Instrumentor(sqlite, multipliers);
  const r2 = createInstrumentedR2(profile.mediaAssets * profile.mediaAssetAvgBytes);
  const queue = createInstrumentedQueue();
  const exec = createExecContext();

  const origin = "https://rin.example";
  const env = {
    DB: d1.db,
    SITE_BUCKET: r2.bucket,
    MIRROR_BUCKET: r2.bucket,
    TASK_QUEUE: queue.queue,
    SITE_ORIGIN: origin,
    RIN_SIGNING_SECRET: "budget-bench-signing-secret-123456",
  } as never;
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  // Warm Worker router / plugin host snapshot once before measurements
  await (await worker.fetch!(new Request(`${origin}/api/v1/health`), env, exec.ctx)).text();
  await (await worker.fetch!(new Request(`${origin}/api/v1/site`), env, exec.ctx)).text();
  await exec.flush();

  return { sqlite, multipliers, d1, r2, queue, exec, worker, env, origin, authHeaders };
}

interface RawScenarioSample {
  d1RowsWritten: number;
  d1RowsRead: number;
  r2ClassA: number;
  r2ClassB: number;
  queueOps: number;
  cpuNs: number;
  queueCpuNs: number;
}

async function runScenario(
  id: string,
  dailyCount: number,
  iterations: number,
  d1: ReturnType<typeof createBillingD1Instrumentor>,
  r2: ReturnType<typeof createInstrumentedR2>,
  queue: ReturnType<typeof createInstrumentedQueue>,
  fn: (i: number) => Promise<void>,
  warmupOrOptions: number | { warmup?: number; after?: (i: number) => Promise<void> } = 1,
): Promise<FreeTierScenarioEntry> {
  const warmup =
    typeof warmupOrOptions === "number" ? warmupOrOptions : (warmupOrOptions.warmup ?? 1);
  const after = typeof warmupOrOptions === "number" ? undefined : warmupOrOptions.after;
  for (let i = 0; i < warmup; i += 1) {
    await fn(-1 - i);
    if (after) await after(-1 - i);
  }
  const samples: RawScenarioSample[] = [];
  for (let i = 0; i < iterations; i += 1) {
    d1.reset();
    r2.reset();
    queue.reset();
    const t0 = Bun.nanoseconds();
    await fn(i);
    const cpuNs = Bun.nanoseconds() - t0;
    let queueCpuNs = 0;
    if (after) {
      const qt0 = Bun.nanoseconds();
      await after(i);
      queueCpuNs = Bun.nanoseconds() - qt0;
    }
    samples.push({
      d1RowsWritten: d1.rowsWritten,
      d1RowsRead: d1.rowsRead,
      r2ClassA: r2.classAOps,
      r2ClassB: r2.classBOps,
      queueOps: queue.queueOps,
      cpuNs,
      queueCpuNs,
    });
  }
  const avg = (pick: (s: RawScenarioSample) => number) =>
    samples.reduce((acc, s) => acc + pick(s), 0) / samples.length;
  const cpuStats = computeLatencyStats(samples.map((s) => s.cpuNs));
  const queueCpuStats = after ? computeLatencyStats(samples.map((s) => s.queueCpuNs)) : undefined;

  const d1RowsWrittenPerOp = avg((s) => s.d1RowsWritten);
  const d1RowsReadPerOp = avg((s) => s.d1RowsRead);
  const r2ClassAPerOp = avg((s) => s.r2ClassA);
  const r2ClassBPerOp = avg((s) => s.r2ClassB);
  const queueOpsPerOp = avg((s) => s.queueOps);

  return {
    id,
    dailyCount,
    d1RowsWrittenPerOp: Math.round(d1RowsWrittenPerOp * 100) / 100,
    d1RowsReadPerOp: Math.round(d1RowsReadPerOp * 100) / 100,
    r2ClassAPerOp: Math.round(r2ClassAPerOp * 100) / 100,
    r2ClassBPerOp: Math.round(r2ClassBPerOp * 100) / 100,
    queueOpsPerOp: Math.round(queueOpsPerOp * 100) / 100,
    cpuMedianMs: Math.round((cpuStats.median / 1e6) * 100) / 100,
    cpuP95Ms: Math.round((cpuStats.p95 / 1e6) * 100) / 100,
    ...(queueCpuStats ? { queueCpuP95Ms: Math.round((queueCpuStats.p95 / 1e6) * 100) / 100 } : {}),
    dailyD1RowsWritten: d1RowsWrittenPerOp * dailyCount,
    dailyD1RowsRead: d1RowsReadPerOp * dailyCount,
    dailyR2ClassAOps: r2ClassAPerOp * dailyCount,
    dailyR2ClassBOps: r2ClassBPerOp * dailyCount,
    dailyQueueOps: queueOpsPerOp * dailyCount,
  };
}

export async function measureFreeTierBudget(
  _rinRoot: string,
  profile: FreeTierWorkloadProfile = DEFAULT_WORKLOAD_PROFILE,
): Promise<FreeTierBudgetReport> {
  const { sqlite, multipliers, d1, r2, queue, exec, worker, env, origin, authHeaders } =
    await seedRealisticBlog(profile);

  const workerFetchOk = async (path: string, init?: RequestInit) => {
    const res = await worker.fetch!(new Request(`${origin}${path}`, init), env, exec.ctx);
    await exec.flush();
    if (!res.ok) {
      throw new Error(`budget scenario ${path} failed (${res.status}): ${await res.text()}`);
    }
    await res.text();
  };

  const drainQueue = async () => {
    await queue.drain(env, async (batch, batchEnv) => {
      await worker.queue!(batch, batchEnv, exec.ctx);
      await exec.flush();
    });
  };

  // Seed initial R2 mirror through the real admin sync endpoint + queue worker so steady-state
  // scenarios measure real content-hash skips, background_jobs, and page_input_deps.
  await workerFetchOk("/api/v1/admin/mirror/sync?background=1", {
    method: "POST",
    headers: authHeaders,
  });
  await drainQueue();

  const scenarios: FreeTierScenarioEntry[] = [];

  // 1. Mirror page served from R2 on edge cache miss (1 R2 GET, 0 D1)
  scenarios.push(
    await runScenario(
      "mirror_page_edge_miss",
      profile.edgeMissesPerDay,
      10,
      d1,
      r2,
      queue,
      async (i) => {
        const key = i % 2 === 0 ? "index.html" : "post/budget-post-1/index.html";
        const obj = await r2.bucket.get(key);
        if (obj) await obj.text();
      },
    ),
  );

  // 2. Dynamic SSR / public API reads through full Worker fetch middleware
  scenarios.push(
    await runScenario(
      "dynamic_ssr_api_read",
      100,
      15,
      d1,
      r2,
      queue,
      async (i) => {
        const idx = Math.abs(i) % 5;
        if (idx === 0) await workerFetchOk("/");
        else if (idx === 1) await workerFetchOk("/post/budget-post-1");
        else if (idx === 2) await workerFetchOk("/api/v1/site");
        else if (idx === 3) await workerFetchOk("/api/v1/entries?limit=20");
        else {
          await workerFetchOk("/api/v1/search?q=cloudflare", {
            headers: { "cf-connecting-ip": `2001:db8::${(Math.abs(i) + 100).toString(16)}` },
          });
        }
      },
      5,
    ),
  );

  // 3. Analytics visit beacon (2,000/day) through full Worker fetch; drain async queue outside HTTP CPU timer
  scenarios.push(
    await runScenario(
      "analytics_visit_beacon",
      profile.visitsPerDay,
      10,
      d1,
      r2,
      queue,
      async (i) => {
        const entryId = (Math.abs(i) % profile.publishedPosts) + 1;
        await workerFetchOk("/api/v1/analytics/visit", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "cf-connecting-ip": `198.51.100.${(Math.abs(i) % 240) + 1}`,
            "user-agent": `BudgetBot/${Math.abs(i) + 1}`,
          },
          body: JSON.stringify({ entryId, path: `/post/budget-post-${entryId}` }),
        });
      },
      { warmup: 2, after: drainQueue },
    ),
  );

  // 4. Guest comment creation (15/day) through full Worker fetch; drain async queue outside HTTP CPU timer
  scenarios.push(
    await runScenario(
      "guest_comment_create",
      15,
      8,
      d1,
      r2,
      queue,
      async (i) => {
        const seq = Math.abs(i) + 100;
        await workerFetchOk("/api/v1/comments", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "cf-connecting-ip": `203.0.113.${seq % 250}`,
          },
          body: JSON.stringify({
            entryId: 1,
            guestName: `Visitor ${seq}`,
            guestEmail: `visitor${seq}@example.com`,
            content: `Benchmark comment ${seq}`,
          }),
        });
      },
      { warmup: 2, after: drainQueue },
    ),
  );

  // 5. Admin dashboard read (30/day) through full Worker fetch
  scenarios.push(
    await runScenario(
      "admin_dashboard_read",
      30,
      9,
      d1,
      r2,
      queue,
      async (i) => {
        const idx = Math.abs(i) % 3;
        if (idx === 0) {
          await workerFetchOk("/api/v1/admin/analytics/overview", { headers: authHeaders });
        } else if (idx === 1) {
          await workerFetchOk("/api/v1/plugins/analytics-insights/storage", {
            headers: authHeaders,
          });
        } else {
          await workerFetchOk("/api/v1/admin/tasks", { headers: authHeaders });
        }
      },
      3,
    ),
  );

  function assertFreshFeeds(expected: string) {
    for (const key of ["rss.xml", "atom.xml", "feed.json"]) {
      if (!r2.text(key).includes(expected))
        throw new Error(`Stale ${key} after queue drain: missing ${expected}`);
    }
  }

  // 6. Burst of 3 rapid entry body edits (2 bursts/day) through real provenance + onAfterApiMutation + queue coalescing
  scenarios.push(
    await runScenario(
      "entry_body_edit_burst_sync",
      2,
      2,
      d1,
      r2,
      queue,
      async (i) => {
        for (let b = 0; b < 3; b += 1) {
          await workerFetchOk("/api/v1/admin/entries/1", {
            method: "PUT",
            headers: authHeaders,
            body: JSON.stringify({
              slug: "budget-post-1",
              type: "post",
              status: "published",
              listed: true,
              tagSlugs: ["tag-1", "tag-2"],
              translations: [
                {
                  locale: "zh-CN",
                  title: "免费额度基准文章 1",
                  summary: "Summary for post 1 (zh-CN).",
                  contentMd: `## Updated ${i}-${b}\n\nSteady-state burst edit.`,
                },
                {
                  locale: "en",
                  title: "Budget Benchmark Post 1",
                  summary: "Summary for post 1 (en).",
                  contentMd: buildRichMarkdown(1, "en").md,
                },
              ],
            }),
          });
        }
        await drainQueue();
        assertFreshFeeds(`Updated ${i}-2`);
      },
      0,
    ),
  );

  // 7. Real entry publish (POST /api/v1/admin/entries) flowing through provenance -> mirror:deps/full -> queue
  scenarios.push(
    await runScenario(
      "entry_publish_full_sync",
      1,
      1,
      d1,
      r2,
      queue,
      async (i) => {
        const slug = `budget-new-post-${Math.abs(i) + 1}`;
        await workerFetchOk("/api/v1/admin/entries", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            slug,
            type: "post",
            status: "published",
            translations: [
              {
                locale: "zh-CN",
                title: `新发布基准文章 ${Math.abs(i) + 1}`,
                contentMd: "## New Post\n\nFull Worker publish flow.",
              },
            ],
          }),
        });
        await drainQueue();
        if (!r2.text(`post/${slug}/index.html`).includes("Full Worker publish flow."))
          throw new Error(`Missing published body for ${slug} after queue drain`);
      },
      0,
    ),
  );

  // 8. Deploy refresh steady-state full mirror sync (unchanged content hashes, 1/day)
  scenarios.push(
    await runScenario(
      "deploy_refresh_steady",
      1,
      1,
      d1,
      r2,
      queue,
      async () => {
        await workerFetchOk("/api/v1/admin/mirror/sync?background=1", {
          method: "POST",
          headers: authHeaders,
        });
        await drainQueue();
      },
      0,
    ),
  );

  // 9. Internal noise writes (plugin_tables / plugin_kv / analytics_events) MUST NOT trigger mirror rebuilds (sdk#91 guard)
  scenarios.push(
    await runScenario(
      "internal_noise_writes",
      10,
      2,
      d1,
      r2,
      queue,
      async (i) => {
        const tracker = createWriteProvenanceTracker();
        const tracedDb = wrapD1ForWriteTrace(d1.db, tracker);
        const nowIso = new Date().toISOString();
        const noiseKey = `bench:noise:${Math.abs(i)}`;
        await tracedDb
          .prepare(
            "INSERT OR REPLACE INTO plugin_tables (plugin_id, table_name, created_at) VALUES (?, ?, ?)",
          )
          .bind("bench-noise", `bench_noise_tbl_${Math.abs(i)}`, nowIso)
          .run();
        await tracedDb
          .prepare(
            "INSERT OR REPLACE INTO plugin_kv (plugin_id, key, value_json, updated_at) VALUES (?, ?, ?, ?)",
          )
          .bind("bench-noise", noiseKey, JSON.stringify({ seq: i }), nowIso)
          .run();
        await tracedDb
          .prepare("DELETE FROM plugin_kv WHERE plugin_id = ? AND key = ?")
          .bind("bench-noise", noiseKey)
          .run();
        try {
          await tracedDb
            .prepare(
              "INSERT INTO analytics_events (ts, metric, path, region, ip, referer) VALUES (?, 1, '/', 'US', '198.51.100.250', '')",
            )
            .bind(Math.floor(Date.now() / 1000))
            .run();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes("no such table")) throw err;
        }
        const snap = snapshotWriteProvenance(tracker);
        if (snap.mutatedTags.length > 0 || snap.structuralTables.length > 0) {
          const lookup = await lookupAffectedPages(d1.db, snap.mutatedTags);
          if (lookup.paths.length > 0 || lookup.overflow || snap.structuralTables.length > 0) {
            await handleMirrorAfterApiMutation({
              request: new Request(`${origin}/api/v1/admin/plugins`, { method: "POST" }),
              response: new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }),
              env,
              pathname: "/api/v1/admin/plugins",
              method: "POST",
              origin,
              parsedBody: { ok: true },
              mutatedTags: snap.mutatedTags,
              affectedPaths: lookup.paths,
              overflow: lookup.overflow,
              structuralTables: snap.structuralTables,
            });
          }
        }
        await drainQueue();
      },
      0,
    ),
  );

  // 10. Hourly maintenance cron (24/day) through real Worker scheduled handler + queue drain + task cleanup
  scenarios.push(
    await runScenario("hourly_maintenance_cron", 24, 2, d1, r2, queue, async () => {
      await worker.scheduled!(
        { cron: "0 * * * *", scheduledTime: Date.now() } as ScheduledController,
        env,
        exec.ctx,
      );
      await exec.flush();
      await drainQueue();
      await reapStaleJobs(d1.db);
      await pruneOldJobs(d1.db);
    }),
  );

  const totalD1Written = scenarios.reduce((sum, s) => sum + s.dailyD1RowsWritten, 0);
  const totalD1Read = scenarios.reduce((sum, s) => sum + s.dailyD1RowsRead, 0);
  const totalR2ClassA = scenarios.reduce((sum, s) => sum + s.dailyR2ClassAOps, 0);
  const totalR2ClassB = scenarios.reduce((sum, s) => sum + s.dailyR2ClassBOps, 0);
  const totalQueueOps = scenarios.reduce((sum, s) => sum + s.dailyQueueOps, 0);
  const totalWorkerRequests =
    profile.edgeHitsPerDay +
    profile.edgeMissesPerDay +
    scenarios
      .filter((s) => s.id !== "mirror_page_edge_miss")
      .reduce(
        (sum, s) => sum + (s.id === "entry_body_edit_burst_sync" ? s.dailyCount * 3 : s.dailyCount),
        0,
      );
  const hotPathCpuP95Ms = Math.max(
    ...scenarios
      .filter(
        (s) =>
          s.id === "mirror_page_edge_miss" ||
          s.id === "dynamic_ssr_api_read" ||
          s.id === "analytics_visit_beacon" ||
          s.id === "guest_comment_create" ||
          s.id === "admin_dashboard_read",
      )
      .map((s) => s.cpuP95Ms),
  );
  const d1StorageBytes = d1.getStorageBytes();
  const r2StorageBytes = r2.getStorageBytes();

  const makeEntry = (
    id: FreeTierResourceId,
    dailyUsage: number,
    unit: FreeTierResourceEntry["unit"],
    note?: string,
  ): FreeTierResourceEntry => {
    const dailyLimit = FREE_TIER_LIMITS[id];
    const usagePct = dailyLimit > 0 ? (dailyUsage / dailyLimit) * 100 : 0;
    return {
      id,
      dailyUsage: Math.round(dailyUsage * 100) / 100,
      dailyLimit,
      unit,
      usagePct: Math.round(usagePct * 100) / 100,
      status: classifyUsageStatus(usagePct),
      ...(note ? { note } : {}),
    };
  };

  const resources: FreeTierResourceEntry[] = [
    makeEntry("d1_rows_written", totalD1Written, "rows"),
    makeEntry("d1_rows_read", totalD1Read, "rows"),
    makeEntry("d1_storage_bytes", d1StorageBytes, "bytes"),
    makeEntry("worker_requests", totalWorkerRequests, "requests"),
    makeEntry("worker_cpu_p95_ms", hotPathCpuP95Ms, "ms", "hot-path p95"),
    makeEntry("r2_storage_bytes", r2StorageBytes, "bytes"),
    makeEntry("r2_class_a_ops", totalR2ClassA, "ops", "1M/mo ÷ 30"),
    makeEntry("r2_class_b_ops", totalR2ClassB, "ops", "10M/mo ÷ 30"),
    makeEntry("queue_ops", totalQueueOps, "ops"),
  ];

  // Verify a settings-only invalidation outside the measured workload.
  await workerFetchOk("/api/v1/admin/settings", {
    method: "PATCH",
    headers: authHeaders,
    body: JSON.stringify({ siteName: "Renamed Budget Blog" }),
  });
  await drainQueue();
  assertFreshFeeds("Renamed Budget Blog");

  sqlite.close();

  return {
    workload: profile,
    resources,
    scenarios,
    d1TableMultipliers: multipliers,
  };
}
