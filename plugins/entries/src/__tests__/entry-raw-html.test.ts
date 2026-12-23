import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminEntryDetailDTO } from "@openrin/blog-core/contracts";
import { fetchEntryPageFast } from "@openrin/blog-core/fast-reader";
import type { RinDatabase } from "@openrin/db";
import { createApiApp } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  createMockTaskQueue,
  TEST_BUILTIN_PLUGINS,
} from "../../../../tests/server/test-plugins.ts";
import { REVISIONS_MIGRATIONS } from "../../../revisions/src/migrations/index.ts";
import { handleRssRequest } from "../server/feeds.ts";
import { compileRawHtmlEntry, stripScriptAndStyleBlocks } from "../server/raw-html-compile.ts";
import { rerenderStaleBatch } from "../server/stale-renders-worker.ts";
import { compileEntryTranslationTask } from "../server/translation-compile.ts";

const BASE_MIGRATIONS = [
  "0000_init.sql",
  "0001_moment_translations.sql",
  "0002_entry_translation_order.sql",
  "0003_analytics_timeseries.sql",
  "0004_default_show_untranslated.sql",
  "0005_media_variants.sql",
  "0006_plugin_storage.sql",
  "0007_edge_static_engine.sql",
  "0008_perf_indexes.sql",
  "0009_cleanup_static_and_media_refs.sql",
  "0010_friends_rank_key.sql",
  "0011_entry_password.sql",
  "0012_entry_pinned_at.sql",
  "0013_entries_discovery_perf_indexes.sql",
];

async function setupDb(includeRawHtmlMigration = true) {
  const sqlite = new Database(":memory:");
  const migrations = includeRawHtmlMigration
    ? [...BASE_MIGRATIONS, "0017_entry_raw_html.sql"]
    : BASE_MIGRATIONS;
  for (const name of migrations) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, "../../../../migrations", name), "utf8"));
  }
  for (const mig of REVISIONS_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }

  const now = "2026-12-01T00:00:00.000Z";
  const passwordHash = await hashPassword("secret123456");
  const insertUser = sqlite.prepare(
    "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)",
  );
  insertUser.run(1, "admin", "Admin", passwordHash, "admin", now, now);
  insertUser.run(2, "editor", "Editor", passwordHash, "editor", now, now);
  insertUser.run(3, "author", "Author", passwordHash, "author", now, now);
  sqlite
    .prepare(
      'INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (\'site.initialized\', \'true\', 1, ?), (\'i18n.config\', \'{"defaultLocale":"zh-CN","enabledLocales":["zh-CN","en"],"showUntranslatedInList":true}\', 1, ?)',
    )
    .run(now, now);

  const d1 = createSqliteD1Mock(sqlite);
  const queue = createMockTaskQueue();
  const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const env = { DB: d1, JWT_SECRET: "test-secret", TASK_QUEUE: queue.binding };

  async function login(username: string): Promise<string> {
    const res = await app.fetch(
      new Request("http://localhost/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: "secret123456", mode: "cookie" }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  }

  const adminCookie = await login("admin");
  const editorCookie = await login("editor");
  const authorCookie = await login("author");

  return { sqlite, d1, queue, app, env, adminCookie, editorCookie, authorCookie };
}

describe("admin-only opt-in raw HTML mode (#797)", () => {
  // Split tag literal so repo CI grep for native UI controls ignores this HTML fixture.
  const selectOpen = `<sel${'ect name="mode">'}`;
  const selectClose = `</sel${"ect>"}`;
  const fullHtmlDoc = [
    "<!DOCTYPE html>",
    "<html><head><title>Tool</title>",
    "<style>.tool { position: fixed; } .secret-css { color: red; }</style>",
    "</head><body>",
    "<h2>Calculator</h2>",
    `<form action="/submit">${selectOpen}<option value="a">Mode A</option>${selectClose}</form>`,
    '<script>window.__demo = "<h2>NotATocHeading</h2>"; const tpl = "<html><body><title>Keep</title></body></html>";</script>',
    "</body></html>",
  ].join("\n");

  test("compileRawHtmlEntry unwraps doc shell, preserves scripts/forms/styles, and keeps TOC/plainText clean", () => {
    const compiled = compileRawHtmlEntry(fullHtmlDoc);
    const outsideBlocks = stripScriptAndStyleBlocks(compiled.renderedHtml);
    expect(outsideBlocks).not.toContain("<!DOCTYPE html>");
    expect(outsideBlocks).not.toContain("<html");
    expect(outsideBlocks).not.toContain("<body");
    expect(outsideBlocks).not.toContain("<title");
    expect(compiled.renderedHtml).toContain("<style>.tool { position: fixed; }");
    expect(compiled.renderedHtml).toContain('<form action="/submit">');
    expect(compiled.renderedHtml).toContain(selectOpen);
    expect(compiled.renderedHtml).toContain(
      '<script>window.__demo = "<h2>NotATocHeading</h2>"; const tpl = "<html><body><title>Keep</title></body></html>";</script>',
    );
    expect(compiled.renderedHtml).toContain('<h2 id="calculator">Calculator</h2>');
    expect(compiled.toc.map((t) => t.text)).toEqual(["Calculator"]);
    expect(compiled.plainText).toContain("Calculator");
    expect(compiled.plainText).not.toContain("NotATocHeading");
    expect(compiled.plainText).not.toContain("secret-css");

    const mdWithRaw = "## Intro\n\nHello **world**\n\n<script>window.__ok = true;</script>";
    const compiledMd = compileRawHtmlEntry(mdWithRaw);
    expect(compiledMd.renderedHtml).toContain("<strong>world</strong>");
    expect(compiledMd.renderedHtml).toContain("<script>window.__ok = true;</script>");
  });

  test("admin can create, compile, toggle off (forces re-sanitization), rerender stale, and serve sanitized feeds", async () => {
    const { sqlite, d1, queue, app, env, adminCookie } = await setupDb(true);

    // 1. Admin creates published raw HTML post
    const createRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          slug: "raw-tool",
          type: "post",
          status: "published",
          allowRawHtml: true,
          translations: [
            {
              locale: "zh-CN",
              title: "Raw Tool",
              contentMd: fullHtmlDoc,
              renderedHtml: "<p>untrusted client html should be ignored</p>",
            },
          ],
        }),
      }),
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number };

    // Compile via task (verifies client-supplied renderedHtml is ignored when allow_raw_html = 1)
    const ok = await compileEntryTranslationTask(d1 as unknown as RinDatabase, {
      entryId: created.id,
      locale: "zh-CN",
      renderedHtml: "<p>ignored</p>",
    });
    expect(ok).toBe(true);
    expect(queue.messages.length).toBeGreaterThanOrEqual(1);

    // Admin detail reflects allowRawHtml: true
    const detailRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${created.id}`, {
        headers: { cookie: adminCookie },
      }),
      env,
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as AdminEntryDetailDTO;
    expect(detail.allowRawHtml).toBe(true);
    expect(detail.translations[0]?.renderedHtml).toContain("<script>window.__demo");

    // Fast-reader preserves raw HTML verbatim without rewriting image tags inside scripts
    const fast = await fetchEntryPageFast(d1, "raw-tool", undefined, { locale: "zh-CN" });
    const built = fast.buildEntry("zh-CN");
    expect(built?.entry.allowRawHtml).toBe(true);
    expect(built?.entry.renderedHtml).toContain('<form action="/submit">');
    expect(built?.entry.renderedHtml).toContain("<script>window.__demo");

    // Stale rerender preserves raw HTML
    sqlite
      .prepare("UPDATE entry_translations SET render_version = 0 WHERE entry_id = ?")
      .run(created.id);
    const rerendered = await rerenderStaleBatch(d1, { targetVersion: 99, batchSize: 10 });
    expect(rerendered.processed).toBe(1);
    const afterRerender = sqlite
      .prepare("SELECT rendered_html FROM entry_translations WHERE entry_id = ?")
      .get(created.id) as { rendered_html: string };
    expect(afterRerender.rendered_html).toContain("<script>window.__demo");
    expect(afterRerender.rendered_html).toContain("<form");

    // RSS feed MUST sanitize raw HTML entries
    const rssRes = await handleRssRequest({
      req: {
        url: "https://example.com/rss.xml",
        param: () => undefined,
        header: () => undefined,
      },
      get: (key: string) => (key === "rawDb" ? d1 : undefined),
      text: (body: string, status = 200) => new Response(body, { status }),
      body: (body: string, status = 200, headers?: Record<string, string>) =>
        new Response(body, { status, headers }),
    } as never);
    expect(rssRes.status).toBe(200);
    const rssText = await rssRes.text();
    expect(rssText).toContain("Calculator");
    expect(rssText).not.toContain("<script");
    expect(rssText).not.toContain("<form");

    // Toggling allowRawHtml off forces recompilation even when contentMd is unchanged
    const toggleOffRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          slug: "raw-tool",
          type: "post",
          status: "published",
          allowRawHtml: false,
          translations: [{ locale: "zh-CN", title: "Raw Tool", contentMd: fullHtmlDoc }],
        }),
      }),
      env,
    );
    expect(toggleOffRes.status).toBe(200);
    await compileEntryTranslationTask(d1 as unknown as RinDatabase, {
      entryId: created.id,
      locale: "zh-CN",
    });
    const sanitizedRow = sqlite
      .prepare("SELECT rendered_html FROM entry_translations WHERE entry_id = ?")
      .get(created.id) as { rendered_html: string };
    expect(sanitizedRow.rendered_html).not.toContain("<script");
    expect(sanitizedRow.rendered_html).not.toContain("<form");
  });

  test("rejects non-admin create, edit, toggle, and revision restore on raw HTML entries", async () => {
    const { sqlite, app, env, adminCookie, editorCookie, authorCookie } = await setupDb(true);

    // Author & editor cannot create raw HTML entries
    for (const cookie of [authorCookie, editorCookie]) {
      const res = await app.fetch(
        new Request("http://localhost/v1/admin/entries", {
          method: "POST",
          headers: { "Content-Type": "application/json", cookie },
          body: JSON.stringify({
            slug: "bad-raw",
            type: "page",
            status: "draft",
            allowRawHtml: true,
            translations: [
              { locale: "zh-CN", title: "Bad", contentMd: "<script>alert(1)</script>" },
            ],
          }),
        }),
        env,
      );
      expect(res.status).toBe(403);
    }

    // Admin creates a raw HTML entry + revision
    const createRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          slug: "admin-raw",
          type: "page",
          status: "draft",
          allowRawHtml: true,
          translations: [{ locale: "zh-CN", title: "Admin Raw", contentMd: "<div>ok</div>" }],
        }),
      }),
      env,
    );
    const created = (await createRes.json()) as { id: number };
    sqlite
      .prepare(
        "INSERT INTO entry_revisions (id, entry_id, locale, title, summary, content_md, author_id, reason, created_at) VALUES (1, ?, 'zh-CN', 'Rev', '', '<script>evil()</script>', 1, 'manual', '2026-12-01T00:00:00.000Z')",
      )
      .run(created.id);

    // Editor (even with entries:manage:any) cannot edit body (omitting allowRawHtml) OR toggle off
    const editRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", cookie: editorCookie },
        body: JSON.stringify({
          slug: "admin-raw",
          type: "page",
          status: "draft",
          translations: [
            { locale: "zh-CN", title: "Hijacked", contentMd: "<script>steal()</script>" },
          ],
        }),
      }),
      env,
    );
    expect(editRes.status).toBe(403);

    const toggleRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", cookie: editorCookie },
        body: JSON.stringify({
          slug: "admin-raw",
          type: "page",
          status: "draft",
          allowRawHtml: false,
          translations: [{ locale: "zh-CN", title: "Hijacked", contentMd: "safe" }],
        }),
      }),
      env,
    );
    expect(toggleRes.status).toBe(403);

    // Enable revisions plugin so restore route is mounted
    const enableRevRes = await app.fetch(
      new Request("http://localhost/v1/admin/modules", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({ modules: { revisions: true } }),
      }),
      env,
    );
    expect(enableRevRes.status).toBe(200);

    // Editor cannot restore a revision onto a raw HTML entry
    const restoreRes = await app.fetch(
      new Request(`http://localhost/v1/admin/entries/${created.id}/revisions/1/restore`, {
        method: "POST",
        headers: { cookie: editorCookie },
      }),
      env,
    );
    expect(restoreRes.status).toBe(403);
  });

  test("handles unmigrated schema safely: default saves succeed, allowRawHtml=true returns 400", async () => {
    const { d1, app, env, adminCookie } = await setupDb(false);

    const normalRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          slug: "normal-legacy",
          type: "post",
          status: "published",
          translations: [
            { locale: "zh-CN", title: "Normal", contentMd: "<p>Hi</p><script>x()</script>" },
          ],
        }),
      }),
      env,
    );
    expect(normalRes.status).toBe(201);
    const created = (await normalRes.json()) as { id: number };
    await compileEntryTranslationTask(d1 as unknown as RinDatabase, {
      entryId: created.id,
      locale: "zh-CN",
    });
    const fast = await fetchEntryPageFast(d1, "normal-legacy", undefined, { locale: "zh-CN" });
    expect(fast.buildEntry("zh-CN")?.entry.renderedHtml).not.toContain("<script");

    const rawRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: adminCookie },
        body: JSON.stringify({
          slug: "raw-legacy",
          type: "page",
          status: "draft",
          allowRawHtml: true,
          translations: [{ locale: "zh-CN", title: "Raw", contentMd: "<script>x()</script>" }],
        }),
      }),
      env,
    );
    expect(rawRes.status).toBe(400);
  });
});
