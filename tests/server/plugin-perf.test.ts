import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  estimateReadingMinutes,
  estimateReadingMinutesFromLengths,
} from "@openrin/blog-core/fast-reader";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import { createApiApp } from "@openrin/server";
import { sha256Hex } from "@openrin/server/crypto";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../.rin/generated/plugin-migrations.ts";
import { BUNDLED_SERVER_PLUGINS } from "../../.rin/generated/server-plugins.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

function createInstrumentedD1(sqlite: Database) {
  const base = createSqliteD1Mock(sqlite);
  let roundtrips = 0;
  const executedSql: string[] = [];

  const wrapStmt = (stmt: D1PreparedStatement, sqlStr: string): D1PreparedStatement => {
    const wrapped = {
      __sql: sqlStr,
      _raw: stmt,
      bind(...args: unknown[]) {
        return wrapStmt(stmt.bind(...args), sqlStr);
      },
      async first<T = unknown>(col?: string): Promise<T | null> {
        roundtrips++;
        executedSql.push(sqlStr);
        return col ? stmt.first<T>(col) : stmt.first<T>();
      },
      async all<T = Record<string, unknown>>() {
        roundtrips++;
        executedSql.push(sqlStr);
        return stmt.all<T>();
      },
      async run() {
        roundtrips++;
        executedSql.push(sqlStr);
        return stmt.run();
      },
      async raw<T = unknown[]>(opts?: { columnNames?: boolean }) {
        roundtrips++;
        executedSql.push(sqlStr);
        return stmt.raw<T>(opts as { columnNames: true });
      },
    };
    return wrapped as unknown as D1PreparedStatement;
  };

  const d1 = {
    prepare(sqlStr: string) {
      return wrapStmt(base.prepare(sqlStr), sqlStr);
    },
    async batch<T = unknown>(stmts: D1PreparedStatement[]) {
      roundtrips++;
      for (const s of stmts) {
        const sql = (s as unknown as { __sql?: string }).__sql;
        if (sql) executedSql.push(sql);
      }
      return base.batch<T>(
        stmts.map((s) => (s as unknown as { _raw?: D1PreparedStatement })._raw ?? s),
      );
    },
    async exec(sqlStr: string) {
      roundtrips++;
      executedSql.push(sqlStr);
      return base.exec(sqlStr);
    },
    withSession() {
      return {
        prepare: d1.prepare,
        batch: d1.batch,
        getBookmark: () => "mock-bm",
      };
    },
  };

  return {
    db: d1 as unknown as D1Database,
    reset() {
      roundtrips = 0;
      executedSql.length = 0;
    },
    get roundtrips() {
      return roundtrips;
    },
    get executedSql() {
      return [...executedSql];
    },
  };
}

async function setupBenchDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    `CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)`,
  );
  const now = new Date().toISOString();
  for (const m of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) {
    sqlite.exec(m.sql);
    if (m.pluginId && m.ownedTables) {
      for (const tbl of m.ownedTables) {
        sqlite.run(
          `INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name, created_at) VALUES (?, ?, ?)`,
          [m.pluginId, tbl, now],
        );
      }
    }
  }
  const token = "rin_pat_perftest1234567890";
  const tokenHash = await sha256Hex(token);
  sqlite.run(
    `INSERT INTO users (id, username, display_name, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'admin', 'active', ?, ?)`,
    [now, now],
  );
  sqlite.run(
    `INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, created_at) VALUES (1, 1, 'test', ?, 'rin_pat_', ?)`,
    [tokenHash, now],
  );

  sqlite.run(
    `INSERT INTO tags (id, slug, name, created_at) VALUES (1, 'cloudflare', 'Cloudflare', ?)`,
    [now],
  );
  sqlite.run(`INSERT INTO tags (id, slug, name, created_at) VALUES (2, 'en-only', 'EN Only', ?)`, [
    now,
  ]);

  sqlite.run(
    `INSERT INTO entries (id, slug, type, status, author_id, published_at, created_at, updated_at) VALUES (1, 'post-1', 'post', 'published', 1, ?, ?, ?)`,
    [now, now, now],
  );
  sqlite.run(
    `INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, toc_json, features_json, render_version, render_mode, updated_at) VALUES (1, 'zh-CN', 'Cloudflare Workers 优化', 'Summary 1', '# Markdown Content 1', '<p>HTML</p>', 'Cloudflare Workers performance profiling and D1 batching optimization guide.', '[]', '{}', 1, 'edge-fallback', ?)`,
    [now],
  );
  sqlite.run(
    `INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES ('1', 'zh-CN', 'Cloudflare Workers 优化', 'Summary 1', 'Cloudflare Workers performance profiling and D1 batching optimization guide.')`,
  );
  sqlite.run(`INSERT INTO entry_tags (entry_id, tag_id) VALUES (1, 1)`, []);

  sqlite.run(
    `INSERT INTO entries (id, slug, type, status, author_id, published_at, created_at, updated_at) VALUES (2, 'post-2', 'post', 'published', 1, ?, ?, ?)`,
    [now, now, now],
  );
  sqlite.run(
    `INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, toc_json, features_json, render_version, render_mode, updated_at) VALUES (2, 'en', 'English Post', 'Summary 2', '# English Markdown', '<p>EN</p>', 'English only post without zh-CN translation.', '[]', '{}', 2, 'browser-full', ?)`,
    [now],
  );
  sqlite.run(
    `INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES ('2', 'en', 'English Post', 'Summary 2', 'English only post without zh-CN translation.')`,
  );
  sqlite.run(`INSERT INTO entry_tags (entry_id, tag_id) VALUES (2, 2)`, []);

  sqlite.run(
    `INSERT INTO friends (id, name, description, avatar_url, site_url, status, health_status, sort_order, created_at, updated_at) VALUES (1, 'F1', '', '/blob/1.png', 'https://f1.example.com', 'pending', 'unknown', 0, ?, ?), (2, 'F2', '', '/blob/2.png', 'https://f2.example.com', 'pending', 'unknown', 1, ?, ?), (3, 'F3', '', '/blob/3.png', 'https://f3.example.com', 'pending', 'unknown', 2, ?, ?)`,
    [now, now, now, now, now, now],
  );

  const inst = createInstrumentedD1(sqlite);
  const app = createApiApp({ plugins: BUNDLED_SERVER_PLUGINS });
  const env = { DB: inst.db, RIN_SIGNING_SECRET: "perf-test-secret-123456" } as never;
  const authHeaders = { Authorization: `Bearer ${token}` };

  // Warmup reconcile + lazy route registration
  await app.fetch(new Request("http://localhost/v1/health"), env);

  return { sqlite, inst, app, env, authHeaders };
}

describe("Plugin performance regressions", () => {
  test("GET /v1/admin/plugins/runtime uses <= 3 D1 roundtrips and returns accurate tables/orphans", async () => {
    const { sqlite, inst, app, env, authHeaders } = await setupBenchDb();
    sqlite.run(
      `INSERT INTO plugin_tables (plugin_id, table_name, created_at) VALUES ('ghost-plugin', 'plugin_ghost_data', ?)`,
      [new Date().toISOString()],
    );
    sqlite.run(`CREATE TABLE plugin_ghost_data (id INTEGER PRIMARY KEY)`);

    // Warm lazy route
    await (
      await app.fetch(
        new Request("http://localhost/v1/admin/plugins/runtime", { headers: authHeaders }),
        env,
      )
    ).text();

    inst.reset();
    const res = await app.fetch(
      new Request("http://localhost/v1/admin/plugins/runtime", { headers: authHeaders }),
      env,
    );
    expect(res.status).toBe(200);
    expect(inst.roundtrips).toBeLessThanOrEqual(3);

    const data = (await res.json()) as {
      plugins: Array<{ id: string; ownedTables: string[] }>;
      orphans: Array<{ pluginId: string; tables: string[] }>;
    };
    const friends = data.plugins.find((p) => p.id === "friends");
    expect(friends?.ownedTables).toContain("friends");
    expect(
      data.orphans.some(
        (o) => o.pluginId === "ghost-plugin" && o.tables.includes("plugin_ghost_data"),
      ),
    ).toBe(true);
  });

  test("GET /v1/admin/entries/stale-renders supports summaryOnly=1 without contentMd", async () => {
    const { inst, app, env, authHeaders } = await setupBenchDb();
    await (
      await app.fetch(
        new Request("http://localhost/v1/admin/entries/stale-renders?targetVersion=99", {
          headers: authHeaders,
        }),
        env,
      )
    ).text();

    inst.reset();
    const summaryRes = await app.fetch(
      new Request(
        "http://localhost/v1/admin/entries/stale-renders?targetVersion=99&summaryOnly=1",
        {
          headers: authHeaders,
        },
      ),
      env,
    );
    expect(summaryRes.status).toBe(200);
    const summaryData = (await summaryRes.json()) as {
      outdatedCount: number;
      fallbackCount: number;
      minCachedVersion: number | null;
      items: Array<{ contentMd: string }>;
    };
    expect(summaryData.outdatedCount).toBe(2);
    expect(summaryData.fallbackCount).toBe(1);
    expect(summaryData.minCachedVersion).toBe(1);
    expect(summaryData.items.every((i) => i.contentMd === "")).toBe(true);

    const fullRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries/stale-renders?targetVersion=99", {
        headers: authHeaders,
      }),
      env,
    );
    const fullData = (await fullRes.json()) as { items: Array<{ contentMd: string }> };
    expect(fullData.items.some((i) => i.contentMd.includes("# Markdown Content 1"))).toBe(true);
  });

  test("GET /v1/search skips LIKE scan on FTS hit and falls back cleanly on substring miss", async () => {
    const { inst, app, env } = await setupBenchDb();
    await (await app.fetch(new Request("http://localhost/v1/search?q=Cloudflare"), env)).text();

    inst.reset();
    const hitRes = await app.fetch(new Request("http://localhost/v1/search?q=Cloudflare"), env);
    expect(hitRes.status).toBe(200);
    expect(inst.roundtrips).toBe(1);
    expect(inst.executedSql.some((s) => s.includes("LIKE ? ESCAPE"))).toBe(false);
    const hitJson = (await hitRes.json()) as { items: Array<{ slug: string; snippet: string }> };
    expect(hitJson.items.length).toBe(1);
    expect(hitJson.items[0]?.slug).toBe("post-1");

    // Partial substring inside a word won't match FTS prefix token, triggering LIKE fallback
    inst.reset();
    const fallbackRes = await app.fetch(new Request("http://localhost/v1/search?q=atching"), env);
    expect(fallbackRes.status).toBe(200);
    expect(inst.roundtrips).toBe(2);
    const fbJson = (await fallbackRes.json()) as {
      items: Array<{ slug: string; snippet: string }>;
    };
    expect(fbJson.items[0]?.slug).toBe("post-1");
    expect(fbJson.items[0]?.snippet).toContain("batching");
  });

  test("GET /v1/tags returns locale-filtered counts in 1 D1 roundtrip", async () => {
    const { inst, app, env } = await setupBenchDb();
    await (await app.fetch(new Request("http://localhost/v1/tags"), env)).text();

    inst.reset();
    const resDefault = await app.fetch(new Request("http://localhost/v1/tags"), env);
    expect(resDefault.status).toBe(200);
    expect(inst.roundtrips).toBe(1);
    const jsonDefault = (await resDefault.json()) as {
      items: Array<{ slug: string; count: number }>;
    };
    expect(jsonDefault.items.map((t) => t.slug).sort()).toEqual(["cloudflare", "en-only"]);

    inst.reset();
    const resEn = await app.fetch(new Request("http://localhost/v1/tags?locale=en"), env);
    expect(resEn.status).toBe(200);
    expect(inst.roundtrips).toBe(1);
    const jsonEn = (await resEn.json()) as { items: Array<{ slug: string; count: number }> };
    expect(jsonEn.items.map((t) => t.slug)).toEqual(["en-only"]);
  });

  test("friends resource action approve/reject batches updates in a single SQL statement", async () => {
    const { sqlite, inst, app, env, authHeaders } = await setupBenchDb();
    await (
      await app.fetch(
        new Request("http://localhost/v1/admin/resources/friends/links", { headers: authHeaders }),
        env,
      )
    ).text();

    inst.reset();
    const res = await app.fetch(
      new Request("http://localhost/v1/admin/resources/friends/links/actions/approve", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [1, 2, 3] }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const updateSqls = inst.executedSql.filter((s) => s.includes("UPDATE friends SET status"));
    expect(updateSqls.length).toBe(1);
    expect(updateSqls[0]).toContain("WHERE id IN (?, ?, ?)");
    const rows = sqlite.query("SELECT status FROM friends ORDER BY id ASC").all() as Array<{
      status: string;
    }>;
    expect(rows.map((r) => r.status)).toEqual(["approved", "approved", "approved"]);
  });

  test("estimateReadingMinutes and estimateReadingMinutesFromLengths handle English, CJK, mixed, and empty", () => {
    expect(estimateReadingMinutes("")).toBe(1);
    expect(estimateReadingMinutes("   \n\t ")).toBe(1);
    expect(estimateReadingMinutes("word ".repeat(450))).toBe(3);
    expect(estimateReadingMinutes("汉".repeat(650))).toBe(3);
    expect(estimateReadingMinutes("hello 世界 ".repeat(200))).toBeGreaterThanOrEqual(2);

    expect(estimateReadingMinutesFromLengths(0, 0)).toBe(1);
    const enText = "hello ".repeat(440);
    expect(
      estimateReadingMinutesFromLengths(enText.length, Buffer.byteLength(enText, "utf8")),
    ).toBeGreaterThanOrEqual(2);
    const cjkText = "中文测试内容".repeat(150);
    expect(
      estimateReadingMinutesFromLengths(cjkText.length, Buffer.byteLength(cjkText, "utf8")),
    ).toBeGreaterThanOrEqual(3);
  });
});
