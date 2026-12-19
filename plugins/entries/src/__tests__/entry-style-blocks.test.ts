import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinDatabase } from "@openrin/db";
import { renderNode } from "@openrin/jsx";
import {
  RENDER_VERSION,
  renderMarkdownEdgeFallback,
  sanitizeRenderedHtml,
} from "@openrin/markdown/edge";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import { StaticComments } from "../../../comments/src/ssr/StaticComments.tsx";
import { compileEntryTranslationTask } from "../server/translation-compile.ts";

function setupEntriesDb() {
  const sqlite = new Database(":memory:");
  for (const file of [
    "../../../../migrations/0000_init.sql",
    "../../../../migrations/0001_moment_translations.sql",
    "../../../../migrations/0002_entry_translation_order.sql",
    "../../../../migrations/0008_perf_indexes.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  const now = new Date().toISOString();
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?)",
    )
    .run(now, now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (1, 'styled-post', 'post', 'published', 1, 0, 1, ?, ?, ?)",
    )
    .run(now, now, now);
  const d1 = createSqliteD1Mock(sqlite);
  return { sqlite, d1, now };
}

describe("admin-authored entry HTML/CSS/SVG fidelity (#616) & quick pin API (#611)", () => {
  const richSnippet = [
    "<style>.card { border-radius: 12px; background: linear-gradient(135deg, #fff, #f3f4f6); }</style>",
    '<div class="card" style="box-shadow: 0 4px 12px rgba(0,0,0,0.1); background: linear-gradient(90deg, #ff6b6b, #5f27cd);">',
    '<button type="button" onclick="alert(1)">Action</button>',
    '<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill-rule="evenodd" clip-rule="evenodd"></path></svg>',
    "<script>window.__xss = true;</script>",
    "</div>",
  ].join("\n");

  test("compileEntryTranslationTask preserves safe <style>, <button>, gradients, box-shadow, and SVG fill-rule while stripping scripts/handlers", async () => {
    const { sqlite, d1, now } = setupEntriesDb();
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (1, 'en', 'Styled', '', ?, '', 0, ?)",
      )
      .run(richSnippet, now);

    // 1. Edge fallback compile from content_md
    const compiledEdge = await compileEntryTranslationTask(d1 as unknown as RinDatabase, {
      entryId: 1,
      locale: "en",
    });
    expect(compiledEdge).toBe(true);
    const edgeRow = sqlite
      .prepare("SELECT rendered_html FROM entry_translations WHERE entry_id = 1 AND locale = 'en'")
      .get() as { rendered_html: string };

    expect(edgeRow.rendered_html).toContain("<style>");
    expect(edgeRow.rendered_html).toContain("border-radius: 12px");
    expect(edgeRow.rendered_html).toContain("<button");
    expect(edgeRow.rendered_html).toContain("box-shadow:");
    expect(edgeRow.rendered_html).toContain("linear-gradient(");
    expect(edgeRow.rendered_html).toContain('fill-rule="evenodd"');
    expect(edgeRow.rendered_html).toContain('clip-rule="evenodd"');
    expect(edgeRow.rendered_html).not.toContain("<script");
    expect(edgeRow.rendered_html).not.toContain("onclick");
    expect(edgeRow.rendered_html).not.toContain("__xss");

    // 2. Supplied renderedHtml path
    const compiledSupplied = await compileEntryTranslationTask(d1 as unknown as RinDatabase, {
      entryId: 1,
      locale: "en",
      renderedHtml: richSnippet,
      renderMode: "edge-fallback",
    });
    expect(compiledSupplied).toBe(true);
    const suppliedRow = sqlite
      .prepare("SELECT rendered_html FROM entry_translations WHERE entry_id = 1 AND locale = 'en'")
      .get() as { rendered_html: string };

    expect(suppliedRow.rendered_html).toContain("<style>");
    expect(suppliedRow.rendered_html).toContain("<button");
    expect(suppliedRow.rendered_html).toContain('fill-rule="evenodd"');
    expect(suppliedRow.rendered_html).not.toContain("<script");
    expect(suppliedRow.rendered_html).not.toContain("onclick");
  });

  test("visitor comments and default sanitization strictly strip or escape <style> blocks", async () => {
    const defaultSanitized = await sanitizeRenderedHtml(richSnippet);
    expect(defaultSanitized).not.toContain("<style");
    expect(defaultSanitized).not.toContain("<script");

    const defaultEdge = await renderMarkdownEdgeFallback(richSnippet);
    expect(defaultEdge.renderedHtml).not.toContain("<style");
    expect(defaultEdge.renderedHtml).not.toContain("<script");

    const commentHtml = renderNode(
      StaticComments({
        entryId: 1,
        locale: "en",
        comments: [
          {
            id: 1,
            entryId: 1,
            parentId: null,
            authorName: "Visitor",
            authorAvatar: null,
            authorWebsite: null,
            isRegisteredUser: false,
            content: "<style>body{display:none}</style><script>alert(1)</script>Hello",
            status: "approved",
            createdAt: "2026-12-18T00:00:00Z",
          },
        ],
        t: (k) => k,
        renderIsland: () => null,
      }),
    );
    expect(commentHtml).not.toContain("<style>");
    expect(commentHtml).toContain("&lt;style&gt;");
    expect(commentHtml).not.toContain("<script>");
  });

  test("PATCH /v1/admin/entries/:id toggles pinned state and returns updated flag", async () => {
    const { sqlite, d1, now } = setupEntriesDb();
    const rawToken = "rin_pat_pin_toggle_test";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawToken));
    const tokenHash = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    sqlite
      .prepare(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes_json, created_at) VALUES (1, 'test', ?, 'rin_pat_p', '[\"*\"]', ?)",
      )
      .run(tokenHash, now);

    const env = { DB: d1, JWT_SECRET: "secret-pin-test" } as unknown as RinEnv;
    const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });

    const pinRes = await app.fetch(
      new Request("https://rin.example/v1/admin/entries/1", {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${rawToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ pinned: true }),
      }),
      env,
    );
    expect(pinRes.status).toBe(200);
    const pinJson = (await pinRes.json()) as { ok: boolean; pinned: boolean };
    expect(pinJson.ok).toBe(true);
    expect(pinJson.pinned).toBe(true);

    const row = sqlite.prepare("SELECT pinned FROM entries WHERE id = 1").get() as {
      pinned: number;
    };
    expect(row.pinned).toBe(1);
  });

  test("PUT /v1/admin/entries/:id recompiles unchanged contentMd when render_version < RENDER_VERSION (#617)", async () => {
    const { sqlite, d1, now } = setupEntriesDb();
    const rawToken = "rin_pat_stale_render_test";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawToken));
    const tokenHash = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    sqlite
      .prepare(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes_json, created_at) VALUES (1, 'test', ?, 'rin_pat_s', '[\"*\"]', ?)",
      )
      .run(tokenHash, now);

    const oldMd = "<style>.box { color: red; }</style>\n\nHello world";
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, sort_order, updated_at) VALUES (1, 'en', 'Old Styled', '', ?, '<p>Hello world</p>', ?, 'edge-fallback', 0, ?)",
      )
      .run(oldMd, RENDER_VERSION - 1, now);

    const queued: unknown[] = [];
    const queue = {
      send: async (msg: unknown) => {
        queued.push(msg);
      },
      sendBatch: async (batch: Array<{ body: unknown }>) => {
        for (const item of batch) queued.push(item.body);
      },
    } as unknown as Queue<unknown>;

    const env = {
      DB: d1,
      TASK_QUEUE: queue,
      JWT_SECRET: "secret-stale-render-test",
    } as unknown as RinEnv;
    const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });

    const res = await app.fetch(
      new Request("https://rin.example/v1/admin/entries/1", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${rawToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          slug: "styled-post",
          type: "post",
          status: "published",
          pinned: false,
          listed: true,
          translations: [
            {
              locale: "en",
              title: "Old Styled",
              summary: "",
              contentMd: oldMd,
            },
          ],
        }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      type: "entries:compile-translation",
      data: { entryId: 1, locale: "en" },
    });

    const row = sqlite
      .prepare("SELECT render_version FROM entry_translations WHERE entry_id = 1 AND locale = 'en'")
      .get() as { render_version: number };
    expect(row.render_version).toBe(0);

    // Once compiled to RENDER_VERSION, saving again with unchanged contentMd does NOT re-enqueue
    const compiled = await compileEntryTranslationTask(d1 as unknown as RinDatabase, {
      entryId: 1,
      locale: "en",
    });
    expect(compiled).toBe(true);
    queued.length = 0;

    const res2 = await app.fetch(
      new Request("https://rin.example/v1/admin/entries/1", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${rawToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          slug: "styled-post",
          type: "post",
          status: "published",
          pinned: false,
          listed: true,
          translations: [
            {
              locale: "en",
              title: "Old Styled",
              summary: "",
              contentMd: oldMd,
            },
          ],
        }),
      }),
      env,
    );
    expect(res2.status).toBe(200);
    expect(queued).toHaveLength(0);
  });
});
