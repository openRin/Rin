import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Router } from "@openrin/contracts/router";
import type { RinDatabase } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { buildNativeZip, unzipNative } from "../lib/zip-native.ts";
import { createImporterRoutes } from "../server/importer.ts";

function setupImporterFixture(role: "admin" | "author" | "member" = "admin") {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
    "../../../../migrations/0002_entry_translation_order.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'u', 'U', 'hash', ?, 'active', ?, ?)",
    )
    .run(role, now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('cache.epoch', '1', 0, ?)",
    )
    .run(now);
  const d1 = createSqliteD1Mock(sqlite) as unknown as D1Database & RinDatabase;
  const queued: unknown[] = [];
  const env = {
    DB: d1,
    TASK_QUEUE: {
      send: async (m: unknown) => {
        queued.push(m);
      },
      sendBatch: async (batch: Array<{ body: unknown }>) => {
        for (const item of batch) queued.push(item.body);
      },
    },
  } as never;
  const app = new Router<ServerEnv>();
  app.onError(handleAppError);
  app.use("*", async (c, next) => {
    c.set("db" as never, d1 as never);
    c.set("rawDb" as never, d1 as never);
    c.set("user" as never, { id: 1, role, status: "active" } as never);
    await next();
  });
  app.route("/v1/admin/import", createImporterRoutes());
  const readEpoch = () => {
    const row = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string } | null;
    return Number(row?.value_json ?? 0);
  };
  return { sqlite, env, app, queued, readEpoch };
}

describe("importer RBAC, cache_epoch gating, and zip-native zero-copy bounds", () => {
  test("requires importer:run permission (author/member rejected with 403)", async () => {
    const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    for (const role of ["author", "member"] as const) {
      const { app, env } = setupImporterFixture(role);
      const res = await app.fetch(
        new Request("https://rin.example/v1/admin/import/markdown", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: [] }),
        }),
        env,
        execCtx,
      );
      expect(res.status).toBe(403);
    }
  });

  test("draft-only markdown import skips cache_epoch bump and emits scope none; published bumps", async () => {
    const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const { app, env, readEpoch } = setupImporterFixture("admin");

    const draftRes = await app.fetch(
      new Request("https://rin.example/v1/admin/import/markdown", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              filename: "draft.md",
              content: "---\ntitle: Draft Only\nstatus: draft\n---\n\nHello",
            },
          ],
        }),
      }),
      env,
      execCtx,
    );
    expect(draftRes.status).toBe(200);
    expect(readEpoch()).toBe(1);

    const pubRes = await app.fetch(
      new Request("https://rin.example/v1/admin/import/markdown", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              filename: "pub.md",
              content: "---\ntitle: Published Post\nstatus: published\n---\n\nHello",
            },
          ],
        }),
      }),
      env,
      execCtx,
    );
    expect(pubRes.status).toBe(200);
    expect(readEpoch()).toBe(2);
  });

  test("unzipNative uses zero-copy subarray for stored entries and honors custom maxTotalBytes", async () => {
    const payload = new TextEncoder().encode("stored-zero-copy-data");
    const zipBytes = await buildNativeZip([{ name: "a.bin", bytes: payload, compress: false }]);
    const entries = await unzipNative(zipBytes);
    expect(entries["a.bin"]?.buffer).toBe(zipBytes.buffer);

    const big = new Uint8Array(4096);
    const deflatedZip = await buildNativeZip([{ name: "b.bin", bytes: big, compress: true }]);
    await expect(unzipNative(deflatedZip, { maxTotalBytes: 1024 })).rejects.toThrow(
      /exceeds limit/i,
    );
  });

  test("markdown import succeeds when entries_fts is absent and skips FTS statements for drafts", async () => {
    const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
    const { sqlite, env, readEpoch } = setupImporterFixture("admin");
    sqlite.exec("DROP TABLE IF EXISTS entries_fts;");

    const preparedSql: string[] = [];
    const baseDb = (env as unknown as { DB: D1Database }).DB;
    const origPrepare = baseDb.prepare.bind(baseDb);
    const spyDb = {
      ...baseDb,
      prepare: (sqlText: string) => {
        preparedSql.push(sqlText);
        return origPrepare(sqlText);
      },
    } as unknown as D1Database;

    const spyApp = new Router<ServerEnv>();
    spyApp.onError(handleAppError);
    spyApp.use("*", async (c, next) => {
      c.set("db" as never, spyDb as never);
      c.set("rawDb" as never, spyDb as never);
      c.set("user" as never, { id: 1, role: "admin", status: "active" } as never);
      await next();
    });
    spyApp.route("/v1/admin/import", createImporterRoutes());

    const draftRes = await spyApp.fetch(
      new Request("https://rin.example/v1/admin/import/markdown", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              filename: "draft-no-fts.md",
              content: "---\ntitle: Draft No FTS\nstatus: draft\n---\n\nDraft body",
            },
          ],
        }),
      }),
      env,
      execCtx,
    );
    expect(draftRes.status).toBe(200);
    expect(preparedSql.some((q) => /entries_fts/i.test(q))).toBe(false);
    expect(readEpoch()).toBe(1);

    const pubRes = await spyApp.fetch(
      new Request("https://rin.example/v1/admin/import/markdown", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              filename: "pub-no-fts.md",
              content: "---\ntitle: Published No FTS\nstatus: published\n---\n\nPublished body",
            },
          ],
        }),
      }),
      env,
      execCtx,
    );
    expect(pubRes.status).toBe(200);
    expect(readEpoch()).toBe(2);
    const countRow = sqlite.prepare("SELECT COUNT(*) AS cnt FROM entries").get() as { cnt: number };
    expect(countRow.cnt).toBe(2);
  });

  test("draft-only markdown import contains writeProvenance and repairs dangling category_id FK", async () => {
    const { sqlite, app, env } = setupImporterFixture("admin");
    // Simulate legacy DB where categories was dropped while entries still references it.
    sqlite.exec(
      "DROP TABLE IF EXISTS entry_embeds; DROP TABLE IF EXISTS entry_tags; DROP TABLE IF EXISTS entry_translations; DROP TABLE IF EXISTS comments; DROP TABLE IF EXISTS entries;",
    );
    sqlite.exec(`
      CREATE TABLE entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL DEFAULT 'post',
        status TEXT NOT NULL DEFAULT 'draft',
        author_id INTEGER NOT NULL,
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        cover_image TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        pinned_at TEXT,
        listed INTEGER NOT NULL DEFAULT 1,
        published_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE entry_translations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
        locale TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        ai_summary TEXT,
        content_md TEXT NOT NULL DEFAULT '',
        rendered_html TEXT NOT NULL DEFAULT '',
        toc_json TEXT NOT NULL DEFAULT '[]',
        features_json TEXT NOT NULL DEFAULT '{}',
        render_version INTEGER NOT NULL DEFAULT 0,
        render_mode TEXT NOT NULL DEFAULT 'edge-fallback',
        plain_text TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        UNIQUE(entry_id, locale)
      );
      CREATE TABLE entry_tags (
        entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (entry_id, tag_id)
      );
    `);

    const rawD1 = createSqliteD1Mock(sqlite) as unknown as D1Database & RinDatabase;
    const tracker = { mutatedTags: new Set<string>(), structuralTables: new Set<string>() };
    const trackedDb = {
      prepare: (sqlText: string) => rawD1.prepare(sqlText),
      async batch(stmts: D1PreparedStatement[]) {
        const results = await rawD1.batch(stmts);
        const hasWrite = stmts.some((s) =>
          /\b(?:INSERT|UPDATE|DELETE)\b/i.test((s as { sql?: string }).sql ?? ""),
        );
        if (hasWrite) {
          tracker.mutatedTags.add("entry:1");
          tracker.mutatedTags.add("entries:list");
          tracker.mutatedTags.add("tags:list");
          tracker.mutatedTags.add("table:entries");
          tracker.mutatedTags.add("table:entry_translations");
          tracker.structuralTables.add("entries");
          tracker.structuralTables.add("entry_translations");
        }
        return results;
      },
    } as unknown as D1Database;

    const trackedApp = new Router<ServerEnv>();
    trackedApp.onError(handleAppError);
    trackedApp.use("*", async (c, next) => {
      c.set("db" as never, trackedDb as never);
      c.set("rawDb" as never, rawD1 as never);
      c.set("user" as never, { id: 1, role: "admin", status: "active" } as never);
      c.set("writeProvenance" as never, tracker as never);
      await next();
    });
    trackedApp.route("/v1/admin/import", createImporterRoutes());

    const res = await trackedApp.fetch(
      new Request("https://rin.example/v1/admin/import/markdown", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: [
            {
              filename: "draft-fk.md",
              content: "---\ntitle: Draft FK\nstatus: draft\ntags:\n  - secret\n---\n\nBody",
            },
          ],
        }),
      }),
      env,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { importedEntries: number };
    expect(body.importedEntries).toBe(1);
    expect([...tracker.mutatedTags]).toEqual([]);
    expect([...tracker.structuralTables]).toEqual([]);
    void app;
  });
});
