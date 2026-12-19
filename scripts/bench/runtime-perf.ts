import { Database } from "bun:sqlite";
import { resolve } from "node:path";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { renderHtmlDocument } from "@openrin/jsx";
import { createApiApp } from "@openrin/server";
import { sha256Hex } from "@openrin/server/crypto";
import { BUNDLED_FEATURE_MANIFESTS } from "../../.rin/generated/feature-manifests.ts";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../.rin/generated/plugin-migrations.ts";
import { BUNDLED_SERVER_PLUGINS, FORCED_MODULE_IDS } from "../../.rin/generated/server-plugins.ts";
import {
  BUNDLED_SSR_PLUGINS,
  BUNDLED_THEME_METADATA_LIST,
  BUNDLED_THEMES,
} from "../../.rin/generated/ssr-plugins.ts";
import { loadRoute } from "../../node_modules/@openrin/web-host/lib/route-loader.js";
import { setWorkerAppConfig } from "../../node_modules/@openrin/web-host/runtime-config.js";
import { renderThemeRoute } from "../../node_modules/@openrin/web-host/ssr/page-registry.js";
import { createSqliteD1Mock } from "../../tests/server/d1-mock.ts";
import { computeLatencyStats, type D1MetricEntry, type LatencyMetricEntry } from "./types.ts";

function createInstrumentedD1(sqlite: Database) {
  const base = createSqliteD1Mock(sqlite);
  let roundtrips = 0;
  let queries = 0;

  const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
    ({
      _raw: stmt,
      bind: (...args: unknown[]) => wrapStmt(stmt.bind(...args)),
      first: async <T = unknown>(col?: string) => {
        roundtrips += 1;
        queries += 1;
        return col ? stmt.first<T>(col) : stmt.first<T>();
      },
      all: async <T = Record<string, unknown>>() => {
        roundtrips += 1;
        queries += 1;
        return stmt.all<T>();
      },
      run: async () => {
        roundtrips += 1;
        queries += 1;
        return stmt.run();
      },
      raw: async <T = unknown[]>(opts?: { columnNames?: boolean }) => {
        roundtrips += 1;
        queries += 1;
        return stmt.raw<T>(opts as { columnNames: true });
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare: (sqlStr: string) => wrapStmt(base.prepare(sqlStr)),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) => {
      roundtrips += 1;
      queries += stmts.length;
      return base.batch<T>(
        stmts.map((s) => (s as unknown as { _raw?: D1PreparedStatement })._raw ?? s),
      );
    },
    exec: async (sqlStr: string) => {
      roundtrips += 1;
      queries += 1;
      return base.exec(sqlStr);
    },
    withSession: () => ({
      prepare: db.prepare,
      batch: db.batch,
      getBookmark: () => "bench-bookmark",
    }),
  };

  return {
    db: db as unknown as D1Database,
    reset() {
      roundtrips = 0;
      queries = 0;
    },
    get roundtrips() {
      return roundtrips;
    },
    get queries() {
      return queries;
    },
  };
}

function buildRichMarkdown(idx: number): { md: string; html: string; toc: string; plain: string } {
  const md = [
    `## Overview ${idx}`,
    "Cloudflare Workers benchmark entry covering D1 batching, edge caching, and streaming SSR.",
    "### Architecture Notes",
    "```ts",
    "export const bench = (x: number) => x * 2;",
    "```",
    "### Summary",
    "See [OpenRin](https://github.com/openRin/Rin) for implementation details.",
  ].join("\n\n");
  const html =
    `<h2 id="overview-${idx}">Overview ${idx}</h2>` +
    "<p>Cloudflare Workers benchmark entry covering D1 batching, edge caching, and streaming SSR.</p>" +
    '<h3 id="architecture-notes">Architecture Notes</h3>' +
    '<pre><code class="language-ts">export const bench = (x: number) =&gt; x * 2;</code></pre>' +
    '<h3 id="summary">Summary</h3>' +
    '<p>See <a href="https://github.com/openRin/Rin">OpenRin</a> for implementation details.</p>';
  const toc = JSON.stringify([
    { id: `overview-${idx}`, text: `Overview ${idx}`, depth: 2 },
    { id: "architecture-notes", text: "Architecture Notes", depth: 3 },
    { id: "summary", text: "Summary", depth: 3 },
  ]);
  const plain = `Overview ${idx} Cloudflare Workers benchmark entry D1 batching edge caching SSR architecture summary.`;
  return { md, html, toc, plain };
}

async function seedBenchEnv() {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
  );
  const now = "2026-12-19T00:00:00.000Z";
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

  const token = "rin_pat_benchtoken1234567890";
  const tokenHash = await sha256Hex(token);
  sqlite.run(
    "INSERT INTO users (id, username, display_name, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'admin', 'active', ?, ?)",
    [now, now],
  );
  sqlite.run(
    "INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, created_at) VALUES (1, 1, 'bench', ?, 'rin_pat_', ?)",
    [tokenHash, now],
  );

  for (let t = 1; t <= 20; t += 1) {
    sqlite.run("INSERT INTO tags (id, slug, name, created_at) VALUES (?, ?, ?, ?)", [
      t,
      `tag-${t}`,
      `Tag ${t}`,
      now,
    ]);
  }

  for (let i = 1; i <= 25; i += 1) {
    const pubAt = new Date(Date.UTC(2026, 11, 19, 0, 0, 0) - i * 86_400_000).toISOString();
    const { md, html, toc, plain } = buildRichMarkdown(i);
    sqlite.run(
      "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (?, ?, 'post', 'published', 1, 1, ?, ?, ?)",
      [i, `bench-post-${i}`, pubAt, pubAt, pubAt],
    );
    sqlite.run(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, toc_json, features_json, render_version, render_mode, updated_at) VALUES (?, 'zh-CN', ?, ?, ?, ?, ?, ?, '{}', 2, 'browser-full', ?)",
      [
        i,
        `Cloudflare Workers Benchmark ${i}`,
        `Summary for benchmark post ${i}.`,
        md,
        html,
        plain,
        toc,
        pubAt,
      ],
    );
    sqlite.run(
      "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, 'zh-CN', ?, ?, ?)",
      [String(i), `Cloudflare Workers Benchmark ${i}`, `Summary for benchmark post ${i}.`, plain],
    );
    sqlite.run("INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)", [i, ((i - 1) % 20) + 1]);
    sqlite.run("INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)", [i, (i % 20) + 1]);
  }

  for (let c = 1; c <= 10; c += 1) {
    sqlite.run(
      "INSERT INTO comments (entry_id, guest_name, guest_email, content, status, created_at, updated_at) VALUES (1, ?, ?, ?, 'approved', ?, ?)",
      [`Reader ${c}`, `reader${c}@example.com`, `Helpful benchmark note ${c}`, now, now],
    );
  }

  setWorkerAppConfig({
    themes: BUNDLED_THEMES,
    themeMetadata: BUNDLED_THEME_METADATA_LIST,
    serverPlugins: BUNDLED_SERVER_PLUGINS,
    ssrPlugins: BUNDLED_SSR_PLUGINS,
    featureManifests: BUNDLED_FEATURE_MANIFESTS,
    forcedModuleIds: FORCED_MODULE_IDS,
    aotDispatch: { routes: [], prefixRoutes: [] },
  });

  const inst = createInstrumentedD1(sqlite);
  const app = createApiApp({ plugins: BUNDLED_SERVER_PLUGINS });
  const env = {
    DB: inst.db,
    RIN_SIGNING_SECRET: "bench-signing-secret-123456",
    TASK_QUEUE: {
      send: async () => {},
      sendBatch: async () => {},
    },
  } as never;
  const authHeaders = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  await (await app.fetch(new Request("http://localhost/v1/health"), env)).text();
  return { inst, app, env, authHeaders };
}

function measureWorkerColdStart(rinRoot: string): LatencyMetricEntry {
  const workerEntry = resolve(rinRoot, ".rin/dist/web/server/index.js");
  const script = `const t0 = Bun.nanoseconds(); const m = await import(${JSON.stringify(workerEntry)}); const dt = Bun.nanoseconds() - t0; if (typeof m.default?.fetch !== "function") process.exit(2); console.log(dt);`;
  const samples: number[] = [];
  for (let i = 0; i < 9; i += 1) {
    const proc = Bun.spawnSync(["bun", "-e", script], { stdout: "pipe", stderr: "pipe" });
    if (proc.exitCode !== 0) {
      throw new Error(`Worker cold-start probe failed: ${proc.stderr.toString()}`);
    }
    const ns = Number(proc.stdout.toString().trim());
    if (i > 0 && Number.isFinite(ns) && ns > 0) samples.push(ns);
  }
  return { name: "perf/cold-start/worker-module", stats: computeLatencyStats(samples) };
}

async function sampleLatency(
  name: string,
  warmup: number,
  iterations: number,
  fn: (i: number) => Promise<void>,
): Promise<LatencyMetricEntry> {
  for (let i = 0; i < warmup; i += 1) await fn(-1 - i);
  const samples: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    const t0 = Bun.nanoseconds();
    await fn(i);
    samples.push(Bun.nanoseconds() - t0);
  }
  return { name, stats: computeLatencyStats(samples) };
}

async function measureD1(
  name: string,
  inst: ReturnType<typeof createInstrumentedD1>,
  fn: () => Promise<void>,
): Promise<D1MetricEntry> {
  await fn();
  inst.reset();
  await fn();
  return { name, roundtrips: inst.roundtrips, queries: inst.queries };
}

export async function measureRuntimePerf(rinRoot: string): Promise<{
  d1: D1MetricEntry[];
  latency: LatencyMetricEntry[];
}> {
  const coldStart = measureWorkerColdStart(rinRoot);
  const { inst, app, env, authHeaders } = await seedBenchEnv();

  const fetchText = async (path: string, init?: RequestInit) => {
    const res = await app.fetch(new Request(`http://localhost${path}`, init), env);
    if (!res.ok) throw new Error(`${path} returned ${res.status}: ${await res.text()}`);
    await res.text();
  };

  const renderSsr = async (pathname: string) => {
    const url = new URL(`https://rin.example${pathname}`);
    const route = await loadRoute(url, env, "bench-bookmark");
    await renderHtmlDocument(renderThemeRoute(url, route));
  };

  let d1CreateSeq = 0;
  const d1: D1MetricEntry[] = [
    await measureD1("perf/d1/api-site", inst, () => fetchText("/v1/site")),
    await measureD1("perf/d1/api-entries-list", inst, () => fetchText("/v1/entries?limit=20")),
    await measureD1("perf/d1/api-entry-detail", inst, () => fetchText("/v1/entries/bench-post-1")),
    await measureD1("perf/d1/api-entry-create", inst, () =>
      fetchText("/v1/admin/entries", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          slug: `bench-d1-create-${++d1CreateSeq}`,
          type: "post",
          status: "draft",
          translations: [
            {
              locale: "zh-CN",
              title: `Bench D1 Entry ${d1CreateSeq}`,
              contentMd: "## Hello\n\nBenchmark write test.",
            },
          ],
        }),
      }),
    ),
    await measureD1("perf/d1/api-tags", inst, () => fetchText("/v1/tags")),
    await measureD1("perf/d1/api-search", inst, () => fetchText("/v1/search?q=cloudflare")),
    await measureD1("perf/d1/ssr-home", inst, () => renderSsr("/")),
    await measureD1("perf/d1/ssr-entry", inst, () => renderSsr("/post/bench-post-1")),
    await measureD1("perf/d1/ssr-tags", inst, () => renderSsr("/tags")),
  ];

  const latency: LatencyMetricEntry[] = [
    coldStart,
    await sampleLatency("perf/ssr/home", 20, 120, () => renderSsr("/")),
    await sampleLatency("perf/ssr/entry", 20, 120, () => renderSsr("/post/bench-post-1")),
    await sampleLatency("perf/ssr/tags", 20, 150, () => renderSsr("/tags")),
    await sampleLatency("perf/api/site", 20, 120, () => fetchText("/v1/site")),
    await sampleLatency("perf/api/entries-list", 20, 100, () => fetchText("/v1/entries?limit=20")),
    await sampleLatency("perf/api/entry-detail", 20, 100, () =>
      fetchText("/v1/entries/bench-post-1"),
    ),
    await sampleLatency("perf/api/entry-create", 5, 30, (i) =>
      fetchText("/v1/admin/entries", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          slug: i < 0 ? `bench-warmup-${-i}` : `bench-create-${i}`,
          type: "post",
          status: "draft",
          translations: [
            {
              locale: "zh-CN",
              title: `Bench Entry ${i}`,
              contentMd: "## Hello\n\nBenchmark write test.",
            },
          ],
        }),
      }),
    ),
    await sampleLatency("perf/api/search", 20, 100, (i) =>
      fetchText("/v1/search?q=cloudflare", {
        headers: { "cf-connecting-ip": `2001:db8::${(i + 1000).toString(16)}` },
      }),
    ),
  ];

  return { d1, latency };
}
