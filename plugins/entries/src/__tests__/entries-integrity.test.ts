import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinDatabase } from "@openrin/db";
import { RENDER_VERSION } from "@openrin/markdown/edge";
import { createApiApp, type RinEnv } from "@openrin/server";
import {
  consumeWriteProvenance,
  resetProvenanceRegistry,
  wrapD1ForReadTrace,
} from "@openrin/server/input-provenance";
import { createPublicMetaApp } from "@openrin/server/meta";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import {
  cancelBatchTranslateJob,
  prepareRecordBatchOutcomeStatement,
  readBatchTranslateJob,
  startBatchTranslateJob,
  translateEntryToLocale,
} from "../ai/translate-entry.ts";
import { ensureEntriesTableProvenance } from "../provenance.ts";
import { buildCompileTaskPayload } from "../server/entries-create.ts";
import { registerFeedRoutes } from "../server/feeds.ts";
import { registerSitemapRoute } from "../server/sitemap.ts";
import { compileEntryTranslationTask } from "../server/translation-compile.ts";
import {
  computeContentHash,
  MAX_INLINE_QUEUE_HTML_BYTES,
} from "../server/translation-compile-constants.ts";

const MIGRATIONS_DIR = resolve(import.meta.dir, "../../../../migrations");

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function createSpyD1(sqlite: Database) {
  const base = createSqliteD1Mock(sqlite);
  const queries: string[] = [];
  let batchCount = 0;

  const wrapStmt = (stmt: D1PreparedStatement, sqlText: string): D1PreparedStatement => {
    const wrapped = {
      bind(...args: unknown[]) {
        return wrapStmt(stmt.bind(...args), sqlText);
      },
      first<T = unknown>(col?: string) {
        queries.push(sqlText);
        return col ? stmt.first<T>(col) : stmt.first<T>();
      },
      all<T = unknown>() {
        queries.push(sqlText);
        return stmt.all<T>();
      },
      run<T = unknown>() {
        queries.push(sqlText);
        return stmt.run<T>();
      },
      raw<T = unknown[]>(opts?: { columnNames?: boolean }) {
        queries.push(sqlText);
        return opts?.columnNames
          ? stmt.raw<T>({ columnNames: true })
          : stmt.raw<T>({ columnNames: false });
      },
    };
    return wrapped as unknown as D1PreparedStatement;
  };

  const d1: D1Database = {
    prepare: (sqlText: string) => wrapStmt(base.prepare(sqlText), sqlText),
    batch: (stmts: D1PreparedStatement[]) => {
      batchCount += 1;
      return base.batch(stmts);
    },
    exec: (sqlText: string) => base.exec(sqlText),
    dump: () => base.dump(),
    withSession: () => d1 as unknown as D1DatabaseSession,
  };

  return {
    d1,
    queries,
    getBatchCount: () => batchCount,
    reset: () => {
      queries.length = 0;
      batchCount = 0;
    },
  };
}

async function setupIntegrityEnv() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0008_perf_indexes.sql",
    "0012_entry_pinned_at.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(MIGRATIONS_DIR, file), "utf8"));
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
    )
    .run(
      "i18n.config",
      JSON.stringify({ defaultLocale: "en", enabledLocales: ["en", "zh-CN"] }),
      now,
    );
  const adminToken = "rin_pat_integrity_admin";
  sqlite
    .prepare(
      "INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes_json, created_at) VALUES (1, 'admin', ?, 'rin_pat_i', '[\"*\"]', ?)",
    )
    .run(await sha256Hex(adminToken), now);

  const spy = createSpyD1(sqlite);
  const queued: Array<{ type: string; data: Record<string, unknown> }> = [];
  const queue = {
    send: async (msg: unknown) => {
      queued.push(msg as { type: string; data: Record<string, unknown> });
    },
    sendBatch: async (batch: Array<{ body: unknown }>) => {
      for (const item of batch) {
        queued.push(item.body as { type: string; data: Record<string, unknown> });
      }
    },
  } as unknown as Queue<unknown>;

  const env = {
    DB: spy.d1,
    TASK_QUEUE: queue,
    JWT_SECRET: "integrity-secret",
  } as unknown as RinEnv;
  const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const req = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`https://rin.example${path}`, init), env);
  const authHeaders = {
    Authorization: `Bearer ${adminToken}`,
    "Content-Type": "application/json",
  };
  const readCacheEpoch = () => {
    const row = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json?: string } | null;
    return row?.value_json ? Number.parseInt(row.value_json, 10) : 1;
  };

  return { sqlite, spy, queued, env, req, authHeaders, now, readCacheEpoch };
}

describe("entries data integrity and incremental skip regressions", () => {
  test("never persists unsanitized client HTML (small or UTF-8 oversized) on create/update", async () => {
    const { sqlite, queued, req, authHeaders } = await setupIntegrityEnv();
    // 40,000 CJK chars = 40k UTF-16 length (< 96k chars), 120k UTF-8 bytes (> 96k bytes!)
    const hugeCjkHtml = `<p>${"中".repeat(40_000)}</p><script>alert(1)</script>`;
    expect(hugeCjkHtml.length).toBeLessThan(MAX_INLINE_QUEUE_HTML_BYTES);

    const payload = buildCompileTaskPayload(1, {
      locale: "zh-CN",
      title: "T",
      summary: "",
      contentMd: "body",
      renderedHtml: hugeCjkHtml,
    });
    expect(payload.hasOversizedHtml).toBe(true);
    expect(payload.data.renderedHtml).toBeUndefined();
    expect(payload.data.useStoredHtml).toBeUndefined();

    // POST draft with oversized XSS HTML -> rendered_html must stay empty ""
    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "xss-check",
        type: "post",
        status: "draft",
        translations: [
          {
            locale: "en",
            title: "XSS",
            summary: "",
            contentMd: "# Safe Title",
            renderedHtml: hugeCjkHtml,
          },
        ],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number; cacheEpoch?: number };
    expect(created.cacheEpoch).toBeUndefined();

    const afterCreate = sqlite
      .prepare("SELECT rendered_html FROM entry_translations WHERE entry_id = ?")
      .get(created.id) as { rendered_html: string };
    expect(afterCreate.rendered_html).toBe("");
    expect(queued[0]?.data.contentHash).toBe(await computeContentHash("# Safe Title"));

    // Seed trusted HTML then PUT with small & oversized XSS -> retains trusted HTML
    sqlite
      .prepare(
        "UPDATE entry_translations SET rendered_html = '<p>Trusted</p>', render_version = ? WHERE entry_id = ?",
      )
      .run(RENDER_VERSION, created.id);
    const updateRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "xss-check",
        type: "post",
        status: "draft",
        translations: [
          {
            locale: "en",
            title: "XSS",
            summary: "",
            contentMd: "# Safe Title Updated",
            renderedHtml: hugeCjkHtml,
          },
        ],
      }),
    });
    expect(updateRes.status).toBe(200);
    const afterUpdate = sqlite
      .prepare("SELECT rendered_html FROM entry_translations WHERE entry_id = ?")
      .get(created.id) as { rendered_html: string };
    expect(afterUpdate.rendered_html).toBe("<p>Trusted</p>");
  });

  test("compileEntryTranslationTask enforces contentHash idempotency and skips epoch/FTS on drafts", async () => {
    const { sqlite, spy, now, readCacheEpoch } = await setupIntegrityEnv();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (1, 'draft-1', 'post', 'draft', 1, 0, 1, NULL, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, sort_order, updated_at) VALUES (1, 'en', 'Draft', '', '# Draft v1', '', 0, 0, ?)",
      )
      .run(now);
    const v1Hash = await computeContentHash("# Draft v1");

    // Compile draft: succeeds, updates HTML, does NOT bump cache_epoch
    const epochBefore = readCacheEpoch();
    const ok1 = await compileEntryTranslationTask(spy.d1 as unknown as RinDatabase, {
      entryId: 1,
      locale: "en",
      contentHash: v1Hash,
    });
    expect(ok1).toBe(true);
    expect(readCacheEpoch()).toBe(epochBefore);
    expect(sqlite.prepare("SELECT COUNT(*) AS cnt FROM entries_fts").get()).toEqual({ cnt: 0 });

    // Duplicate delivery at same version -> skipped
    const dup = await compileEntryTranslationTask(spy.d1 as unknown as RinDatabase, {
      entryId: 1,
      locale: "en",
      contentHash: v1Hash,
    });
    expect(dup).toBe(false);

    // Stale delivery after content_md changes -> skipped
    sqlite
      .prepare(
        "UPDATE entry_translations SET content_md = '# Draft v2', render_version = 0 WHERE entry_id = 1",
      )
      .run();
    const stale = await compileEntryTranslationTask(spy.d1 as unknown as RinDatabase, {
      entryId: 1,
      locale: "en",
      contentHash: v1Hash,
    });
    expect(stale).toBe(false);
  });

  test("translateEntryToLocale preserves entries_fts.rowid = entry_translations.id across multi-locale writes", async () => {
    const { sqlite, spy, now } = await setupIntegrityEnv();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (1, 'multi', 'post', 'published', 1, 0, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (id, entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at) VALUES (42, 1, 'en', 'Hello', 'Sum', '# Hello World', '<h1>Hello World</h1>', 'Hello World', 0, ?)",
      )
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO entries_fts (rowid, entry_id, locale, title, summary, plain_text) VALUES (42, 1, 'en', 'Hello', 'Sum', 'Hello World')",
      )
      .run();

    const aiEnv = {
      AI: {
        async run() {
          return {
            response: JSON.stringify({
              title: "你好",
              summary: "摘要",
              contentMd: "# 你好世界",
            }),
          };
        },
      },
    } as unknown as RinEnv;

    const res = await translateEntryToLocale(spy.d1, 1, "zh-CN", { env: aiEnv });
    expect(res).toEqual({ ok: true, skipped: false, published: true, listed: true });

    const trRows = sqlite
      .prepare("SELECT id, locale FROM entry_translations WHERE entry_id = 1 ORDER BY id ASC")
      .all() as Array<{ id: number; locale: string }>;
    const ftsRows = sqlite
      .prepare("SELECT rowid, locale FROM entries_fts WHERE entry_id = 1 ORDER BY rowid ASC")
      .all() as Array<{ rowid: number; locale: string }>;
    expect(trRows.length).toBe(2);
    expect(ftsRows).toEqual(trRows.map((r) => ({ rowid: r.id, locale: r.locale })));
  });

  test("translateEntryToLocale succeeds without entries_fts, forwards markdownHooks, and skips FTS on drafts", async () => {
    const { sqlite, spy, now } = await setupIntegrityEnv();
    const preparedSql: string[] = [];
    const origPrepare = spy.d1.prepare.bind(spy.d1);
    const trackingD1: D1Database = {
      prepare: (sqlText: string) => {
        preparedSql.push(sqlText);
        return origPrepare(sqlText);
      },
      batch: (stmts) => spy.d1.batch(stmts),
      exec: (sqlText) => spy.d1.exec(sqlText),
      dump: () => spy.d1.dump(),
      withSession: (constraintOrBookmark) => spy.d1.withSession(constraintOrBookmark),
    };
    sqlite.exec("DROP TABLE IF EXISTS entries_fts;");
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (1, 'no-fts-pub', 'post', 'published', 1, 0, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at) VALUES (1, 'en', 'Hello', 'Sum', '# Hello TOKEN', '<h1>Hello TOKEN</h1>', 'Hello TOKEN', 0, ?)",
      )
      .run(now);
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (2, 'no-fts-draft', 'post', 'draft', 1, 0, 1, NULL, ?, ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at) VALUES (2, 'en', 'Draft', 'Sum', '# Draft Body', '<h1>Draft Body</h1>', 'Draft Body', 0, ?)",
      )
      .run(now);

    const aiEnv = {
      AI: {
        async run() {
          return {
            response: JSON.stringify({
              title: "你好",
              summary: "摘要",
              contentMd: "# 你好 TOKEN",
            }),
          };
        },
      },
    } as unknown as RinEnv;

    const pubRes = await translateEntryToLocale(trackingD1, 1, "zh-CN", {
      env: aiEnv,
      markdownHooks: {
        afterRender: [(html) => html.replace("TOKEN", "HOOKED_TRANSLATION")],
      },
    });
    expect(pubRes).toEqual({ ok: true, skipped: false, published: true, listed: true });
    const pubTr = sqlite
      .prepare(
        "SELECT rendered_html FROM entry_translations WHERE entry_id = 1 AND locale = 'zh-CN'",
      )
      .get() as { rendered_html: string };
    expect(pubTr.rendered_html).toContain("HOOKED_TRANSLATION");

    preparedSql.length = 0;
    const draftRes = await translateEntryToLocale(trackingD1, 2, "zh-CN", { env: aiEnv });
    expect(draftRes).toEqual({ ok: true, skipped: false, published: false, listed: false });
    expect(preparedSql.some((q) => /entries_fts/i.test(q))).toBe(false);
    const draftTr = sqlite
      .prepare("SELECT title FROM entry_translations WHERE entry_id = 2 AND locale = 'zh-CN'")
      .get() as { title: string } | null;
    expect(draftTr?.title).toBe("你好");
  });

  test("AI translation respects cancellation before AI call, mid-flight, and never flips cancelled job to completed", async () => {
    const { sqlite, spy, now } = await setupIntegrityEnv();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (1, 'cancel-me', 'post', 'published', 1, 0, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order, updated_at) VALUES (1, 'en', 'Title', '', '# Body', '<h1>Body</h1>', 'Body', 0, ?)",
      )
      .run(now);

    const job = await startBatchTranslateJob(spy.d1, "job-cancel-1", "queue", 2);
    expect(job.status).toBe("running");

    // 1. Pre-AI cancellation prevents AI call
    await cancelBatchTranslateJob(spy.d1, "job-cancel-1");
    let aiCalls = 0;
    const preCancelEnv = {
      AI: {
        async run() {
          aiCalls += 1;
          return { response: JSON.stringify({ title: "X", summary: "", contentMd: "X" }) };
        },
      },
    } as unknown as RinEnv;
    const preRes = await translateEntryToLocale(spy.d1, 1, "zh-CN", {
      env: preCancelEnv,
      jobId: "job-cancel-1",
    });
    expect(preRes).toEqual({ ok: false, skipped: true, reason: "cancelled" });
    expect(aiCalls).toBe(0);

    // 2. Late outcome cannot flip cancelled job back to completed
    await prepareRecordBatchOutcomeStatement(spy.d1, "job-cancel-1", "completed").run();
    const afterLate = await readBatchTranslateJob(spy.d1);
    expect(afterLate?.status).toBe("failed");
    expect(afterLate?.lastError).toBe("Cancelled by user");

    // 3. Mid-flight cancellation prevents committing translation
    await startBatchTranslateJob(spy.d1, "job-cancel-2", "queue", 1);
    const midCancelEnv = {
      AI: {
        async run() {
          await cancelBatchTranslateJob(spy.d1, "job-cancel-2");
          return {
            response: JSON.stringify({ title: "不应该保存", summary: "", contentMd: "不应该保存" }),
          };
        },
      },
    } as unknown as RinEnv;
    const midRes = await translateEntryToLocale(spy.d1, 1, "zh-CN", {
      env: midCancelEnv,
      jobId: "job-cancel-2",
    });
    expect(midRes).toEqual({ ok: false, skipped: true, reason: "cancelled" });
    const zhRow = sqlite
      .prepare("SELECT id FROM entry_translations WHERE entry_id = 1 AND locale = 'zh-CN'")
      .get();
    expect(zhRow).toBeNull();
  });

  test("bulk updates skip already-matching rows and draft mutations skip cache_epoch bumps", async () => {
    const { req, authHeaders, readCacheEpoch } = await setupIntegrityEnv();
    const epochStart = readCacheEpoch();

    // Draft create -> no epoch bump
    const draftRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "draft-epoch",
        type: "post",
        status: "draft",
        translations: [{ locale: "en", title: "D", summary: "", contentMd: "" }],
      }),
    });
    const draft = (await draftRes.json()) as { id: number; cacheEpoch?: number };
    expect(draft.cacheEpoch).toBeUndefined();
    expect(readCacheEpoch()).toBe(epochStart);

    // Draft patch -> no epoch bump
    const patchRes = await req(`/v1/admin/entries/${draft.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ pinned: true }),
    });
    expect(patchRes.status).toBe(200);
    expect(readCacheEpoch()).toBe(epochStart);

    // Bulk unpublish on already-draft entry -> affectedCount: 0
    const bulkUnpub = await req("/v1/admin/entries/batch", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ ids: [draft.id], action: "unpublish" }),
    });
    expect(((await bulkUnpub.json()) as { affectedCount: number }).affectedCount).toBe(0);

    // Bulk pin on already-pinned entry -> affectedCount: 0
    const bulkPin = await req("/v1/admin/entries/batch", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ ids: [draft.id], action: "pin" }),
    });
    expect(((await bulkPin.json()) as { affectedCount: number }).affectedCount).toBe(0);

    // Bulk pin/unpin/delete on draft entry -> skips cache_epoch bump & emits scope none
    const draft2Res = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "draft-bulk-scope",
        type: "post",
        status: "draft",
        translations: [{ locale: "en", title: "D2", summary: "", contentMd: "" }],
      }),
    });
    const draft2 = (await draft2Res.json()) as { id: number };
    const bulkDraftPin = await req("/v1/admin/entries/batch", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ ids: [draft2.id], action: "pin" }),
    });
    expect(bulkDraftPin.status).toBe(200);
    expect(((await bulkDraftPin.json()) as { cacheEpoch: number }).cacheEpoch).toBe(0);
    expect(readCacheEpoch()).toBe(epochStart);

    const bulkDraftDel = await req("/v1/admin/entries/batch", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ ids: [draft2.id], action: "delete" }),
    });
    expect(bulkDraftDel.status).toBe(200);
    expect(((await bulkDraftDel.json()) as { cacheEpoch: number }).cacheEpoch).toBe(0);
    expect(readCacheEpoch()).toBe(epochStart);

    // Draft delete -> no epoch bump
    const delRes = await req(`/v1/admin/entries/${draft.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);
    expect(readCacheEpoch()).toBe(epochStart);
  });

  test("GET /v1/entries/:slug emits ETag and returns 304 on matching If-None-Match", async () => {
    const { req, authHeaders } = await setupIntegrityEnv();
    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "etag-check",
        type: "post",
        status: "published",
        translations: [{ locale: "en", title: "ETag Post", summary: "", contentMd: "Hello" }],
      }),
    });
    expect(createRes.status).toBe(201);

    const res1 = await req("/v1/entries/etag-check");
    expect(res1.status).toBe(200);
    const etag = res1.headers.get("ETag");
    expect(etag).toBeTruthy();
    expect(res1.headers.get("Cache-Control")).toContain("s-maxage=");

    const res304 = await req("/v1/entries/etag-check", { headers: { "If-None-Match": etag! } });
    expect(res304.status).toBe(304);
    expect(res304.headers.get("ETag")).toBe(etag);
  });

  test("feeds return 404 in 0 D1 RTTs for invalid locale and support ETag/304; sitemap batches categories in 1 RTT and supports ETag/304", async () => {
    const { spy, env, now, sqlite } = await setupIntegrityEnv();
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?)",
      )
      .run("modules.states", JSON.stringify({ entries: true, categories: true }), now);
    sqlite
      .prepare(
        "CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, updated_at TEXT)",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO categories (slug, name, sort_order, updated_at) VALUES ('tech', 'Tech', 0, ?)",
      )
      .run(now);

    const meta = createPublicMetaApp({
      extraRoutes: [
        (app) => {
          app.use("*", async (c, next) => {
            c.set("pluginHost", {
              kernel: {
                events: {
                  async serial(name: string, payload: unknown) {
                    if (name === "sitemap:batch-plan") {
                      const p = payload as {
                        db: D1Database;
                        statements: unknown[];
                        applyResults: Array<
                          (
                            results: ReadonlyArray<{ results?: unknown[] }>,
                            offset: number,
                            urls: Array<{ path: string; lastmod?: string }>,
                          ) => number
                        >;
                      };
                      p.statements.push(
                        p.db.prepare(
                          "SELECT slug, updated_at FROM categories ORDER BY sort_order ASC, id ASC",
                        ),
                      );
                      p.applyResults.push((results, offset, urls) => {
                        urls.push({ path: "/categories" });
                        for (const row of (results[offset]?.results ?? []) as Array<{
                          slug: string;
                          updated_at?: string | null;
                        }>) {
                          urls.push({
                            path: `/categories/${row.slug}`,
                            lastmod: row.updated_at ? row.updated_at.slice(0, 10) : undefined,
                          });
                        }
                        return 1;
                      });
                    }
                  },
                  async waterfall(_name: string, initial: unknown) {
                    return initial;
                  },
                },
              },
            } as never);
            await next();
          });
        },
        registerFeedRoutes,
        registerSitemapRoute,
      ],
    });

    // Invalid locale feed -> 404 in 0 D1 queries/batches
    spy.reset();
    const badFeed = await meta.fetch(new Request("https://rin.example/xx-INVALID/rss.xml"), env);
    expect(badFeed.status).toBe(404);
    expect(spy.queries.length).toBe(0);
    expect(spy.getBatchCount()).toBe(0);

    for (const path of ["/rss.xml", "/atom.xml", "/feed.json"]) {
      const deps = new Set<string>();
      const res = await meta.fetch(new Request(`https://rin.example${path}`), {
        ...env,
        DB: wrapD1ForReadTrace(env.DB, deps),
      });
      expect(res.status).toBe(200);
      expect(deps.has("site:siteName")).toBe(true);
      expect(deps.has("site:siteDescription")).toBe(true);
    }

    // Valid feed -> ETag & 304
    const rssRes = await meta.fetch(new Request("https://rin.example/rss.xml"), env);
    expect(rssRes.status).toBe(200);
    const rssEtag = rssRes.headers.get("ETag");
    expect(rssEtag).toBeTruthy();
    const rss304 = await meta.fetch(
      new Request("https://rin.example/rss.xml", { headers: { "If-None-Match": rssEtag! } }),
      env,
    );
    expect(rss304.status).toBe(304);

    // Sitemap -> 1 batch RTT including categories & ETag/304
    spy.reset();
    const smRes = await meta.fetch(new Request("https://rin.example/sitemap.xml"), env);
    expect(smRes.status).toBe(200);
    expect(spy.getBatchCount()).toBe(1);
    const smXml = await smRes.text();
    expect(smXml).toContain("/categories/tech");
    const smEtag = smRes.headers.get("ETag");
    expect(smEtag).toBeTruthy();
    const sm304 = await meta.fetch(
      new Request("https://rin.example/sitemap.xml", { headers: { "If-None-Match": smEtag! } }),
      env,
    );
    expect(sm304.status).toBe(304);
  });

  test("sitemap emits XSLT declaration, omits single-locale hreflang, preserves multi-locale hreflang, and serves /sitemap.xsl in 0 D1 RTTs", async () => {
    const { spy, env, now, sqlite } = await setupIntegrityEnv();
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
      )
      .run(
        "i18n.config",
        JSON.stringify({ defaultLocale: "zh-CN", enabledLocales: ["zh-CN", "en"] }),
        now,
      );

    // Insert one single-locale post and one dual-locale post
    const singlePostId = Number(
      sqlite
        .prepare(
          "INSERT INTO entries (author_id, slug, type, status, listed, pinned, published_at, created_at, updated_at) VALUES (1, 'only-zh', 'post', 'published', 1, 0, ?, ?, ?)",
        )
        .run(now, now, now).lastInsertRowid,
    );
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, sort_order, updated_at) VALUES (?, 'zh-CN', '仅中文', 'S', 'C', 0, ?)",
      )
      .run(singlePostId, now);

    const dualPostId = Number(
      sqlite
        .prepare(
          "INSERT INTO entries (author_id, slug, type, status, listed, pinned, published_at, created_at, updated_at) VALUES (1, 'both-locales', 'post', 'published', 1, 0, ?, ?, ?)",
        )
        .run(now, now, now).lastInsertRowid,
    );
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, sort_order, updated_at) VALUES (?, 'zh-CN', '双语中文', 'S', 'C', 0, ?)",
      )
      .run(dualPostId, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, sort_order, updated_at) VALUES (?, 'en', 'Dual EN', 'S', 'C', 1, ?)",
      )
      .run(dualPostId, now);

    const meta = createPublicMetaApp({
      extraRoutes: [registerSitemapRoute],
    });

    const smRes = await meta.fetch(new Request("https://rin.example/sitemap.xml"), env);
    expect(smRes.status).toBe(200);
    const smXml = await smRes.text();
    expect(
      smXml.startsWith(
        '<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/xsl" href="/sitemap.xsl"?>',
      ),
    ).toBe(true);

    const extractBlock = (loc: string) => {
      const m = smXml.match(
        new RegExp(
          `<url>\\s*<loc>${loc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</loc>[\\s\\S]*?</url>`,
        ),
      );
      return m?.[0] ?? "";
    };

    const singleBlock = extractBlock("https://rin.example/post/only-zh");
    expect(singleBlock).toContain("<loc>https://rin.example/post/only-zh</loc>");
    expect(singleBlock).not.toContain("<xhtml:link");

    const dualZhBlock = extractBlock("https://rin.example/post/both-locales");
    expect(dualZhBlock).toContain('hreflang="zh-CN"');
    expect(dualZhBlock).toContain('hreflang="en"');

    // /sitemap.xsl returns 200 in 0 D1 RTTs with XSLT Content-Type and 24h Cache-Control
    spy.reset();
    const xslRes = await meta.fetch(new Request("https://rin.example/sitemap.xsl"), env);
    expect(xslRes.status).toBe(200);
    expect(spy.queries.length).toBe(0);
    expect(spy.getBatchCount()).toBe(0);
    expect(xslRes.headers.get("Content-Type")).toBe("application/xslt+xml; charset=utf-8");
    expect(xslRes.headers.get("Cache-Control")).toBe("public, max-age=86400");
    const xslBody = await xslRes.text();
    expect(xslBody).toContain("<xsl:stylesheet");
    expect(xslBody).toContain("sitemap:urlset/sitemap:url");
    expect(xslBody.toLowerCase()).not.toContain("<script");
    expect(xslBody.toLowerCase()).not.toContain("border-left");
    expect(xslBody.toLowerCase()).not.toContain("border-inline-start");

    // Single-locale site omits hreflang even on home
    sqlite
      .prepare("UPDATE site_settings SET value_json = ? WHERE key = 'i18n.config'")
      .run(JSON.stringify({ defaultLocale: "zh-CN", enabledLocales: ["zh-CN"] }));
    const singleSiteRes = await meta.fetch(new Request("https://rin.example/sitemap.xml"), env);
    expect(singleSiteRes.status).toBe(200);
    const singleSiteXml = await singleSiteRes.text();
    expect(singleSiteXml).not.toContain("<xhtml:link");
  });

  test("PUT /v1/admin/entries/:id skips unchanged translation UPSERT and unchanged entry_tags DELETE/INSERT", async () => {
    const { sqlite, spy, req, authHeaders } = await setupIntegrityEnv();
    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "skip-unchanged",
        type: "post",
        status: "published",
        tagSlugs: ["cloudflare", "workers"],
        translations: [{ locale: "en", title: "Hello", summary: "Sum", contentMd: "# Hello" }],
      }),
    });
    expect(createRes.status).toBe(201);
    const { id } = (await createRes.json()) as { id: number };

    // Mark compiled at current RENDER_VERSION so update treats translation as unchanged
    sqlite
      .prepare(
        "UPDATE entry_translations SET rendered_html = '<h1>Hello</h1>', render_version = ? WHERE entry_id = ?",
      )
      .run(RENDER_VERSION, id);

    // Track SQL statements passed into db.batch
    const batchedSql: string[] = [];
    const origBatch = spy.d1.batch.bind(spy.d1);
    const origPrepare = spy.d1.prepare.bind(spy.d1);
    const trackedSql = new WeakMap<D1PreparedStatement, string>();
    spy.d1.prepare = (sqlText: string) => {
      const wrap = (st: D1PreparedStatement): D1PreparedStatement => {
        trackedSql.set(st, sqlText);
        const wrapped: D1PreparedStatement = {
          bind: (...args: unknown[]) => wrap(st.bind(...args)),
          first: <T = unknown>(col?: string) => (col ? st.first<T>(col) : st.first<T>()),
          all: <T = unknown>() => st.all<T>(),
          run: <T = unknown>() => st.run<T>(),
          raw: <T = unknown[]>(opts?: { columnNames?: boolean }) =>
            opts?.columnNames
              ? st.raw<T>({ columnNames: true })
              : st.raw<T>({ columnNames: false }),
        } as unknown as D1PreparedStatement;
        trackedSql.set(wrapped, sqlText);
        return wrapped;
      };
      return wrap(origPrepare(sqlText));
    };
    spy.d1.batch = (stmts: D1PreparedStatement[]) => {
      for (const st of stmts) {
        const s = trackedSql.get(st);
        if (s) batchedSql.push(s);
      }
      return origBatch(stmts);
    };

    const putRes = await req(`/v1/admin/entries/${id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "skip-unchanged",
        type: "post",
        status: "published",
        tagSlugs: ["workers", "cloudflare"],
        translations: [{ locale: "en", title: "Hello", summary: "Sum", contentMd: "# Hello" }],
      }),
    });
    expect(putRes.status).toBe(200);
    expect(batchedSql.some((s) => s.includes("INSERT INTO entry_translations"))).toBe(false);
    expect(batchedSql.some((s) => s.includes("DELETE FROM entry_tags"))).toBe(false);
    expect(batchedSql.some((s) => s.includes("DELETE FROM entries_fts"))).toBe(false);

    // Body-only edit uses UPDATE entry_translations (not INSERT), omits unchanged columns, and defers mirror
    batchedSql.length = 0;
    const bodyOnlyRes = await req(`/v1/admin/entries/${id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "skip-unchanged",
        type: "post",
        status: "published",
        tagSlugs: ["workers", "cloudflare"],
        translations: [
          { locale: "en", title: "Hello", summary: "Sum", contentMd: "# Hello Updated" },
        ],
      }),
    });
    expect(bodyOnlyRes.status).toBe(200);
    expect(bodyOnlyRes.headers.get("X-Rin-Task-Defer-Mirror")).toBe("1");
    expect(batchedSql.some((s) => s.includes("INSERT INTO entry_translations"))).toBe(false);
    expect(batchedSql.some((s) => s.includes("UPDATE entry_translations"))).toBe(true);
    const entryUpdateSql = batchedSql.find((s) => s.startsWith("UPDATE entries SET")) ?? "";
    expect(entryUpdateSql).not.toContain("slug =");
    expect(entryUpdateSql).not.toContain("status =");
    expect(entryUpdateSql).not.toContain("type =");
    expect(entryUpdateSql).not.toContain("listed =");
  });
});

test("mixed bulk mutations expose only public entry IDs to the mirror", async () => {
  const { sqlite, req, authHeaders, now } = await setupIntegrityEnv();
  sqlite
    .prepare(`INSERT INTO entries (id,slug,type,status,author_id,created_at,updated_at) VALUES
    (11,'visible','post','published',1,?,?),(12,'hidden','post','draft',1,?,?)`)
    .run(now, now, now, now);
  for (const action of ["pin", "delete"]) {
    const response = await req("/v1/admin/entries/batch", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ ids: [11, 12], action }),
    });
    expect(response.status).toBe(200);
    const trace = consumeWriteProvenance(response);
    expect(trace?.mutatedTags).toContain("entry:11");
    expect(trace?.mutatedTags).not.toContain("entry:12");
    expect(trace?.structuralTables.includes("entries")).toBe(action === "delete");
  }
});

describe("unlisted entry write provenance regressions", () => {
  const LIST_TAGS = [
    "entries:list",
    "tags:list",
    "entry_tags:list",
    "table:entries",
    "table:entry_translations",
    "table:entry_tags",
    "table:tags",
  ];
  const LIST_STRUCTURAL_TABLES = ["entry_translations", "entry_tags", "tags"];

  function expectNoListInvalidation(trace: ReturnType<typeof consumeWriteProvenance>) {
    expect(trace).not.toBeNull();
    for (const tag of LIST_TAGS) {
      expect(trace!.mutatedTags).not.toContain(tag);
    }
    for (const table of LIST_STRUCTURAL_TABLES) {
      expect(trace!.structuralTables).not.toContain(table);
    }
  }

  test("creating, updating, pinning, and deleting unlisted entries never emit list/tag provenance", async () => {
    const { req, authHeaders } = await setupIntegrityEnv();

    // 1. POST new published unlisted entry with tags
    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "secret-post",
        type: "post",
        status: "published",
        listed: false,
        tagSlugs: ["hidden-tag"],
        translations: [{ locale: "en", title: "Secret", summary: "Hidden", contentMd: "# Secret" }],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number };
    const createTrace = consumeWriteProvenance(createRes);
    expect(createTrace?.mutatedTags).toContain(`entry:${created.id}`);
    expect(createTrace?.structuralTables).toContain("entries");
    expectNoListInvalidation(createTrace);

    // 2. PUT update title, summary, tags, and add a new locale on an unlisted entry
    const updateRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "secret-post",
        type: "post",
        status: "published",
        listed: false,
        tagSlugs: ["hidden-tag", "another-tag"],
        translations: [
          { locale: "en", title: "Secret Updated", summary: "Updated", contentMd: "# Secret" },
          { locale: "zh-CN", title: "秘密", summary: "隐藏", contentMd: "# 秘密" },
        ],
      }),
    });
    expect(updateRes.status).toBe(200);
    const updateTrace = consumeWriteProvenance(updateRes);
    expect(updateTrace?.mutatedTags).toContain(`entry:${created.id}`);
    expectNoListInvalidation(updateTrace);

    // 3. PATCH pinned on an unlisted entry
    const pinRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ pinned: true }),
    });
    expect(pinRes.status).toBe(200);
    const pinTrace = consumeWriteProvenance(pinRes);
    expect(pinTrace?.mutatedTags).toContain(`entry:${created.id}`);
    expectNoListInvalidation(pinTrace);

    // 4. DELETE unlisted entry
    const delRes = await req(`/v1/admin/entries/${created.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);
    const delTrace = consumeWriteProvenance(delRes);
    expect(delTrace?.mutatedTags).toContain(`entry:${created.id}`);
    expect(delTrace?.structuralTables).toContain("entries");
    expectNoListInvalidation(delTrace);
  });

  test("draft -> published unlisted omits list tags, while toggling listed emits entries:list", async () => {
    const { req, authHeaders } = await setupIntegrityEnv();

    const draftRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "draft-to-unlisted",
        type: "post",
        status: "draft",
        listed: false,
        translations: [{ locale: "en", title: "Draft", summary: "S", contentMd: "Body" }],
      }),
    });
    expect(draftRes.status).toBe(201);
    const { id } = (await draftRes.json()) as { id: number };

    // draft -> published unlisted
    const pubUnlistedRes = await req(`/v1/admin/entries/${id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "draft-to-unlisted",
        type: "post",
        status: "published",
        listed: false,
        translations: [{ locale: "en", title: "Draft", summary: "S", contentMd: "Body" }],
      }),
    });
    expect(pubUnlistedRes.status).toBe(200);
    const pubUnlistedTrace = consumeWriteProvenance(pubUnlistedRes);
    expect(pubUnlistedTrace?.mutatedTags).toContain(`entry:${id}`);
    expect(pubUnlistedTrace?.structuralTables).toContain("entries");
    expectNoListInvalidation(pubUnlistedTrace);

    // PATCH unlisted -> listed
    const listRes = await req(`/v1/admin/entries/${id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ listed: true }),
    });
    expect(listRes.status).toBe(200);
    const listTrace = consumeWriteProvenance(listRes);
    expect(listTrace?.mutatedTags).toContain(`entry:${id}`);
    expect(listTrace?.mutatedTags).toContain("entries:list");
    expect(listTrace?.structuralTables).toContain("entries");

    // PUT listed -> unlisted
    const unlistRes = await req(`/v1/admin/entries/${id}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "draft-to-unlisted",
        type: "post",
        status: "published",
        listed: false,
        translations: [{ locale: "en", title: "Draft", summary: "S", contentMd: "Body" }],
      }),
    });
    expect(unlistRes.status).toBe(200);
    const unlistTrace = consumeWriteProvenance(unlistRes);
    expect(unlistTrace?.mutatedTags).toContain(`entry:${id}`);
    expect(unlistTrace?.mutatedTags).toContain("entries:list");
    expect(unlistTrace?.structuralTables).toContain("entries");
  });

  test("batch operations omit entries:list for unlisted-only entries and emit it for mixed batches", async () => {
    const { sqlite, req, authHeaders, now } = await setupIntegrityEnv();
    sqlite
      .prepare(
        `INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES
         (21, 'unlisted-draft', 'post', 'draft', 0, 1, NULL, ?, ?),
         (22, 'listed-pub', 'post', 'published', 1, 1, ?, ?, ?)`,
      )
      .run(now, now, now, now, now);

    for (const action of ["publish", "pin", "unpublish", "delete"] as const) {
      if (action === "delete") {
        // Re-publish 21 first so it is visible before deletion
        sqlite
          .prepare("UPDATE entries SET status = 'published', published_at = ? WHERE id = 21")
          .run(now);
      }
      const res = await req("/v1/admin/entries/batch", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ ids: [21], action }),
      });
      expect(res.status).toBe(200);
      const trace = consumeWriteProvenance(res);
      expect(trace?.mutatedTags).toContain("entry:21");
      expectNoListInvalidation(trace);
    }

    // Re-seed an unlisted draft and run a mixed batch containing a listed entry (22)
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (23, 'unlisted-mix', 'post', 'draft', 0, 1, NULL, ?, ?)",
      )
      .run(now, now);
    const mixRes = await req("/v1/admin/entries/batch", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ ids: [22, 23], action: "pin" }),
    });
    expect(mixRes.status).toBe(200);
    const mixTrace = consumeWriteProvenance(mixRes);
    expect(mixTrace?.mutatedTags).toContain("entry:22");
    expect(mixTrace?.mutatedTags).toContain("entries:list");
  });

  test("cold-isolate feed and sitemap read traces register entries provenance instead of table:entries", async () => {
    const { sqlite, env, now } = await setupIntegrityEnv();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (31, 'public-post', 'post', 'published', 1, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, updated_at) VALUES (31, 'en', 'Public', 'Summary', 'Hi', '<p>Hi</p>', ?, ?)",
      )
      .run(RENDER_VERSION, now);

    const meta = createPublicMetaApp({ extraRoutes: [registerFeedRoutes, registerSitemapRoute] });
    try {
      resetProvenanceRegistry();
      const rssDeps = new Set<string>();
      const rssRes = await meta.fetch(new Request("https://rin.example/rss.xml"), {
        ...env,
        DB: wrapD1ForReadTrace(env.DB, rssDeps),
      });
      expect(rssRes.status).toBe(200);
      expect(rssDeps.has("entries:list")).toBe(true);
      expect(rssDeps.has("table:entries")).toBe(false);
      expect(rssDeps.has("table:entry_translations")).toBe(false);

      resetProvenanceRegistry();
      const sitemapDeps = new Set<string>();
      const sitemapRes = await meta.fetch(new Request("https://rin.example/sitemap.xml"), {
        ...env,
        DB: wrapD1ForReadTrace(env.DB, sitemapDeps),
      });
      expect(sitemapRes.status).toBe(200);
      expect(sitemapDeps.has("entries:list")).toBe(true);
      expect(sitemapDeps.has("table:entries")).toBe(false);
      expect(sitemapDeps.has("table:entry_translations")).toBe(false);
    } finally {
      ensureEntriesTableProvenance();
    }
  });
});
