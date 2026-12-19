import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BLOG_SETTING_KEYS, type SearchResponseDTO } from "@openrin/blog-core/contracts";
import { SETTING_KEYS } from "@openrin/blog-core/fast-reader";
import { Router } from "@openrin/contracts/router";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { resetFallbackRateLimiter } from "@openrin/server/rate-limit";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { searchEntriesFast } from "../server/fast-search.ts";
import { createSearchRoutes } from "../server/routes.ts";

const MIGRATIONS_DIR = resolve(import.meta.dir, "../../../../migrations");

function createSpyD1(sqlite: Database) {
  const base = createSqliteD1Mock(sqlite);
  const executedSql: string[] = [];
  const boundArgs: unknown[][] = [];

  const wrapStmt = (stmt: D1PreparedStatement, sqlText: string): D1PreparedStatement => {
    const wrapped = {
      bind(...args: unknown[]) {
        boundArgs.push(args);
        return wrapStmt(stmt.bind(...args), sqlText);
      },
      first<T = unknown>(col?: string) {
        executedSql.push(sqlText);
        return col ? stmt.first<T>(col) : stmt.first<T>();
      },
      all<T = unknown>() {
        executedSql.push(sqlText);
        return stmt.all<T>();
      },
      run<T = unknown>() {
        executedSql.push(sqlText);
        return stmt.run<T>();
      },
      raw<T = unknown[]>(opts?: { columnNames?: boolean }) {
        executedSql.push(sqlText);
        return opts?.columnNames
          ? stmt.raw<T>({ columnNames: true })
          : stmt.raw<T>({ columnNames: false });
      },
    };
    return wrapped as unknown as D1PreparedStatement;
  };

  const d1: D1Database = {
    prepare: (sqlText: string) => wrapStmt(base.prepare(sqlText), sqlText),
    batch: (stmts: D1PreparedStatement[]) => base.batch(stmts),
    exec: (sqlText: string) => base.exec(sqlText),
    dump: () => base.dump(),
    withSession: () => d1 as unknown as D1DatabaseSession,
  };

  return { d1, executedSql, boundArgs };
}

function createSearchTestDb(opts?: { includePasswordColumn?: boolean; includeFts?: boolean }) {
  const includePasswordColumn = opts?.includePasswordColumn ?? true;
  const includeFts = opts?.includeFts ?? true;

  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const files = [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    ...(includePasswordColumn ? ["0011_entry_password.sql"] : []),
  ];
  for (const file of files) {
    sqlite.exec(readFileSync(resolve(MIGRATIONS_DIR, file), "utf8"));
  }
  if (!includeFts) {
    sqlite.exec("DROP TABLE IF EXISTS entries_fts;");
  }

  const now = "2026-12-19T00:00:00.000Z";
  sqlite
    .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1), (?, ?, 1)")
    .run(
      SETTING_KEYS.I18N_CONFIG,
      JSON.stringify({ defaultLocale: "en", enabledLocales: ["en", "zh-CN"] }),
      BLOG_SETTING_KEYS.ENTRIES_CONFIG,
      JSON.stringify({ postPermalinkFormat: "/posts/:slug" }),
    );

  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, role, status) VALUES (1, 'alice', 'Alice', 'admin', 'active')",
    )
    .run();

  const insertEntry = includePasswordColumn
    ? sqlite.prepare(
        "INSERT INTO entries (id, slug, type, status, listed, password_hash, author_id, published_at, updated_at) VALUES (?, ?, 'post', 'published', 1, ?, 1, ?, ?)",
      )
    : sqlite.prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, updated_at) VALUES (?, ?, 'post', 'published', 1, 1, ?, ?)",
      );

  const insertTr = sqlite.prepare(
    "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text) VALUES (?, ?, ?, ?, '', '', ?)",
  );
  const insertFts = includeFts
    ? sqlite.prepare(
        "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, ?, ?, ?, ?)",
      )
    : null;

  const addEntry = (
    id: number,
    slug: string,
    publishedAt: string,
    passwordHash: string | null,
    translations: Array<{ locale: string; title: string; summary: string; plainText: string }>,
  ) => {
    if (includePasswordColumn) {
      insertEntry.run(id, slug, passwordHash, publishedAt, publishedAt);
    } else {
      insertEntry.run(id, slug, publishedAt, publishedAt);
    }
    for (const tr of translations) {
      insertTr.run(id, tr.locale, tr.title, tr.summary, tr.plainText);
      // Store entry_id as TEXT to match FTS5 untyped column affinity in D1/SQLite
      insertFts?.run(String(id), tr.locale, tr.title, tr.summary, tr.plainText);
    }
  };

  addEntry(1, "alpha-post", "2026-12-19T10:00:00.000Z", null, [
    {
      locale: "zh-CN",
      title: "Cloudflare 中文指南",
      summary: "中文摘要",
      plainText: "Cloudflare edge guide in Chinese with shared keyword cloudtopic.",
    },
    {
      locale: "en",
      title: "Cloudflare English Guide",
      summary: "English summary",
      plainText: "Cloudflare edge guide in English with shared keyword cloudtopic.",
    },
  ]);

  addEntry(2, "beta-post", "2026-12-18T10:00:00.000Z", null, [
    {
      locale: "en",
      title: "Cloudflare English Only",
      summary: "Only English",
      plainText: "Another article mentioning cloudtopic in English only.",
    },
  ]);

  const longPrefix = "Intro text ".repeat(20);
  addEntry(3, "gamma-post", "2026-12-17T10:00:00.000Z", null, [
    {
      locale: "zh-CN",
      title: "Substring Target",
      summary: "Fallback check",
      plainText: `${longPrefix}special hyperbatching optimization notes.`,
    },
  ]);

  if (includePasswordColumn) {
    addEntry(4, "secret-post", now, "salt:hash", [
      {
        locale: "en",
        title: "Cloudflare Protected",
        summary: "Hidden summary",
        plainText: "TOPSECRET cloudtopic confidential body.",
      },
    ]);
  }

  const spy = createSpyD1(sqlite);
  const app = new Router<ServerEnv>();
  app.use("*", async (c, next) => {
    c.set("rawDb", spy.d1);
    return next();
  });
  app.route("/v1/search", createSearchRoutes());

  const env = { DB: spy.d1 } as unknown as RinEnv;
  const req = (path: string) => app.fetch(new Request(`https://rin.example${path}`), env);

  return { sqlite, ...spy, req };
}

afterEach(() => {
  resetFallbackRateLimiter();
});

describe("search security and route unification", () => {
  test("fails closed when entries.password_hash column is missing (FTS, LIKE, and route)", async () => {
    const { d1, executedSql } = createSearchTestDb({ includePasswordColumn: false });
    await expect(searchEntriesFast(d1, "cloudtopic", "en")).rejects.toThrow(/password_hash/i);
    expect(executedSql.length).toBe(1);
    expect(executedSql[0]).toContain("e.password_hash IS NULL");

    const likeOnly = createSearchTestDb({ includePasswordColumn: false });
    await expect(searchEntriesFast(likeOnly.d1, "::: ***")).rejects.toThrow(/password_hash/i);
    expect(likeOnly.executedSql[0]).toContain("e.password_hash IS NULL");

    const noFts = createSearchTestDb({ includePasswordColumn: false, includeFts: false });
    await expect(searchEntriesFast(noFts.d1, "cloudtopic", "en")).rejects.toThrow(/password_hash/i);

    const routeDb = createSearchTestDb({ includePasswordColumn: false });
    const res = await routeDb.req("/v1/search?q=cloudtopic&locale=en");
    expect(res.status).toBe(500);
  });

  test("routes.ts unifies onto searchEntriesFast with CAST join, setting key constants, locale preference, dedup, pagination, and LIKE fallback", async () => {
    const { executedSql, boundArgs, req } = createSearchTestDb();

    // 1. Default locale from bound SETTING_KEYS.I18N_CONFIG + permalink from BLOG_SETTING_KEYS.ENTRIES_CONFIG
    const res = await req("/v1/search?q=cloudtopic");
    expect(res.status).toBe(200);
    const data = (await res.json()) as SearchResponseDTO;
    expect(data.total).toBe(2);
    expect(new Set(data.items.map((i) => i.slug))).toEqual(new Set(["alpha-post", "beta-post"]));
    const alpha = data.items.find((i) => i.slug === "alpha-post");
    expect(alpha?.locale).toBe("en");
    expect(alpha?.path).toBe("/posts/alpha-post");
    expect(data.items.some((i) => i.slug === "secret-post")).toBe(false);

    expect(executedSql.length).toBe(1);
    expect(executedSql[0]).toContain("CAST(entries_fts.entry_id AS INTEGER)");
    expect(executedSql[0]).toContain("e.password_hash IS NULL");
    expect(executedSql[0]).not.toContain("'i18n.config'");
    expect(executedSql[0]).not.toContain("'entries.config'");
    expect(boundArgs[0]).toContain(SETTING_KEYS.I18N_CONFIG);
    expect(boundArgs[0]).toContain(BLOG_SETTING_KEYS.ENTRIES_CONFIG);

    // 2. Explicit locale ranks matching translation first and retains other-locale entries
    const zhRes = await req("/v1/search?q=cloudtopic&locale=zh-CN");
    expect(zhRes.status).toBe(200);
    const zhData = (await zhRes.json()) as SearchResponseDTO;
    expect(zhData.total).toBe(2);
    expect(zhData.items[0]?.slug).toBe("alpha-post");
    expect(zhData.items[0]?.locale).toBe("zh-CN");
    expect(zhData.items[1]?.slug).toBe("beta-post");
    expect(zhData.items[1]?.locale).toBe("en");

    // 3. Pagination preserves total and slices items
    const pageRes = await req("/v1/search?q=cloudtopic&locale=zh-CN&limit=1&offset=1");
    expect(pageRes.status).toBe(200);
    const pageData = (await pageRes.json()) as SearchResponseDTO;
    expect(pageData.total).toBe(2);
    expect(pageData.items).toHaveLength(1);
    expect(pageData.items[0]?.slug).toBe("beta-post");

    // 4. LIKE fallback triggers on FTS 0-hit substring miss and builds centered excerpt
    const fbRes = await req("/v1/search?q=atching");
    expect(fbRes.status).toBe(200);
    const fbData = (await fbRes.json()) as SearchResponseDTO;
    expect(fbData.items).toHaveLength(1);
    expect(fbData.items[0]?.slug).toBe("gamma-post");
    expect(fbData.items[0]?.snippet).toContain("hyperbatching");

    // 5. Protected entry never leaks on FTS or LIKE path
    const secretRes = await req("/v1/search?q=TOPSECRET");
    expect(secretRes.status).toBe(200);
    expect(((await secretRes.json()) as SearchResponseDTO).items).toHaveLength(0);
  });

  test("searchEntriesFast default mode strictly filters locale and excludes protected entries", async () => {
    const { d1 } = createSearchTestDb();
    const zhOnly = await searchEntriesFast(d1, "cloudtopic", "zh-CN");
    expect(zhOnly.map((i) => i.slug)).toEqual(["alpha-post"]);
    expect(zhOnly[0]?.locale).toBe("zh-CN");
    expect(zhOnly[0]?.path).toBe("/posts/alpha-post");

    const secretHits = await searchEntriesFast(d1, "TOPSECRET");
    expect(secretHits).toHaveLength(0);
  });

  test("clamps search query length to 128 characters", async () => {
    const { req } = createSearchTestDb();
    const longQuery = "a".repeat(250);
    const res = await req(`/v1/search?q=${longQuery}`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as SearchResponseDTO;
    expect(data.query.length).toBe(128);
  });
});
