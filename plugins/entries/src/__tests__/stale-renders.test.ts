import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  RerenderStaleEntriesResponse,
  StaleRendersResponse,
} from "@openrin/blog-core/contracts";
import { RENDER_VERSION } from "@openrin/markdown/edge";
import { createApiApp, type RinEnv } from "@openrin/server";
import { CACHE_SCOPE_HEADER } from "@openrin/server/cache-scope";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { TEST_BUILTIN_PLUGINS } from "../../../../tests/server/test-plugins.ts";
import { createEntryRoutes } from "../server/entries.ts";

async function sha256Hex(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function setupStaleRendersEnv() {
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
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', 'hash', 'admin', 'active', ?, ?), (2, 'author', 'Author', 'hash', 'author', 'active', ?, ?)",
    )
    .run(now, now, now, now);

  const adminToken = "rin_pat_stale_admin";
  const authorToken = "rin_pat_stale_author";
  sqlite
    .prepare(
      "INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes_json, created_at) VALUES (1, 'admin', ?, 'rin_pat_a', '[\"*\"]', ?), (2, 'author', ?, 'rin_pat_u', '[\"*\"]', ?)",
    )
    .run(await sha256Hex(adminToken), now, await sha256Hex(authorToken), now);

  const d1 = createSqliteD1Mock(sqlite);
  const env = { DB: d1, JWT_SECRET: "stale-renders-secret" } as unknown as RinEnv;
  const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });

  const req = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`https://rin.example${path}`, init), env);

  const readCacheEpoch = () => {
    const row = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json?: string } | null;
    if (!row?.value_json) return 1;
    const parsed = JSON.parse(row.value_json) as number;
    return Number.isFinite(parsed) ? parsed : 1;
  };

  return { sqlite, d1, env, req, adminToken, authorToken, now, readCacheEpoch };
}

describe("stale-renders backend endpoints", () => {
  test("GET /stale-renders ignores edge-fallback at current RENDER_VERSION and returns only outdated rows", async () => {
    const { sqlite, req, adminToken, authorToken, now } = await setupStaleRendersEnv();

    // Entry 1 (admin): edge-fallback at current RENDER_VERSION -> NOT stale
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (1, 'fresh-edge', 'post', 'published', 1, 0, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at) VALUES (1, 'en', 'Fresh Edge', '', '# Fresh', '<h1>Fresh</h1>', ?, 'edge-fallback', 'Fresh', 0, ?)",
      )
      .run(RENDER_VERSION, now);

    // Entry 2 (admin): outdated version -> STALE
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (2, 'old-admin', 'post', 'published', 1, 0, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at) VALUES (2, 'en', 'Old Admin', '', '# Old Admin', '<p>old</p>', ?, 'edge-fallback', 'old', 0, ?)",
      )
      .run(RENDER_VERSION - 1, now);

    // Entry 3 (author): outdated version -> STALE
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (3, 'old-author', 'post', 'published', 2, 0, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at) VALUES (3, 'zh-CN', 'Old Author', '', '# Old Author', '<p>old</p>', 1, 'edge-fallback', 'old', 0, ?)",
      )
      .run(now);

    const adminRes = await req("/v1/admin/entries/stale-renders", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminRes.status).toBe(200);
    const adminBody = (await adminRes.json()) as StaleRendersResponse;
    expect(adminBody.currentRenderVersion).toBe(RENDER_VERSION);
    expect(adminBody.outdatedCount).toBe(2);
    expect(adminBody.minCachedVersion).toBe(1);
    expect(adminBody.items.map((i) => i.entryId)).toEqual([2, 3]);
    expect("fallbackCount" in adminBody).toBe(false);

    // Author only sees their own outdated entry count in summaryOnly aggregate mode
    const authorSummaryRes = await req("/v1/admin/entries/stale-renders?summaryOnly=1", {
      headers: { Authorization: `Bearer ${authorToken}` },
    });
    expect(authorSummaryRes.status).toBe(200);
    const authorSummaryBody = (await authorSummaryRes.json()) as StaleRendersResponse;
    expect(authorSummaryBody.outdatedCount).toBe(1);
    expect(authorSummaryBody.minCachedVersion).toBe(1);
    expect(authorSummaryBody.items).toEqual([]);

    // Admin summaryOnly aggregates all outdated rows without materializing items
    const adminSummaryRes = await req("/v1/admin/entries/stale-renders?summaryOnly=1", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminSummaryRes.status).toBe(200);
    const adminSummaryBody = (await adminSummaryRes.json()) as StaleRendersResponse;
    expect(adminSummaryBody.outdatedCount).toBe(2);
    expect(adminSummaryBody.minCachedVersion).toBe(1);
    expect(adminSummaryBody.items).toEqual([]);

    // Non-summary mode still scopes author to only their own outdated entries
    const authorRes = await req("/v1/admin/entries/stale-renders", {
      headers: { Authorization: `Bearer ${authorToken}` },
    });
    expect(authorRes.status).toBe(200);
    const authorBody = (await authorRes.json()) as StaleRendersResponse;
    expect(authorBody.outdatedCount).toBe(1);
    expect(authorBody.items.map((i) => i.entryId)).toEqual([3]);
  });

  test("POST /stale-renders/rerender batches updates, enforces ownership, syncs FTS, preserves <style>, and bumps cache epoch", async () => {
    const { sqlite, req, adminToken, authorToken, now, readCacheEpoch } =
      await setupStaleRendersEnv();

    const styledMd =
      "<style>.badge { color: teal; }</style>\n\n# Updated Heading\n\nFreshly re-rendered keyword.";
    for (const [id, slug, authorId, ver, md] of [
      [1, "admin-stale-1", 1, 1, styledMd],
      [2, "admin-stale-2", 1, 2, "# Second\n\nSecond body"],
      [3, "author-stale-1", 2, 1, "# Author Post\n\nAuthor updated text"],
    ] as const) {
      sqlite
        .prepare(
          "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (?, ?, 'post', 'published', ?, 0, 1, ?, ?, ?)",
        )
        .run(id, slug, authorId, now, now, now);
      sqlite
        .prepare(
          "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at) VALUES (?, 'en', ?, '', ?, '<p>stale</p>', ?, 'edge-fallback', 'stale', 0, ?)",
        )
        .run(id, slug, md, ver, now);
      sqlite
        .prepare(
          "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, 'en', ?, '', 'stale')",
        )
        .run(id, slug);
    }

    const epochBefore = readCacheEpoch();

    // Author can only re-render their own entry
    const authorRes = await req("/v1/admin/entries/stale-renders/rerender", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${authorToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ batchSize: 10 }),
    });
    expect(authorRes.status).toBe(200);
    expect(authorRes.headers.get(CACHE_SCOPE_HEADER)).toBe("full");
    const authorBody = (await authorRes.json()) as RerenderStaleEntriesResponse;
    expect(authorBody).toMatchObject({
      processed: 1,
      failed: 0,
      remaining: 0,
      currentRenderVersion: RENDER_VERSION,
    });
    expect(readCacheEpoch()).toBe(epochBefore + 1);

    const entry1AfterAuthor = sqlite
      .prepare("SELECT render_version FROM entry_translations WHERE entry_id = 1 AND locale = 'en'")
      .get() as { render_version: number };
    expect(entry1AfterAuthor.render_version).toBe(1);

    const entry3Fts = sqlite
      .prepare("SELECT plain_text FROM entries_fts WHERE entry_id = 3 AND locale = 'en'")
      .get() as { plain_text: string };
    expect(entry3Fts.plain_text).toContain("Author updated text");

    // Admin batch 1 (batchSize: 1) processes entry 1 and reports remaining: 1
    const batch1Res = await req("/v1/admin/entries/stale-renders/rerender", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ batchSize: 1 }),
    });
    expect(batch1Res.status).toBe(200);
    const batch1Body = (await batch1Res.json()) as RerenderStaleEntriesResponse;
    expect(batch1Body.processed).toBe(1);
    expect(batch1Body.failed).toBe(0);
    expect(batch1Body.remaining).toBe(1);
    expect(readCacheEpoch()).toBe(epochBefore + 2);

    const entry1Row = sqlite
      .prepare(
        "SELECT rendered_html, render_version, render_mode, plain_text FROM entry_translations WHERE entry_id = 1 AND locale = 'en'",
      )
      .get() as {
      rendered_html: string;
      render_version: number;
      render_mode: string;
      plain_text: string;
    };
    expect(entry1Row.render_version).toBe(RENDER_VERSION);
    expect(entry1Row.render_mode).toBe("edge-fallback");
    expect(entry1Row.rendered_html).toContain("<style>");
    expect(entry1Row.rendered_html).toContain("color: teal");
    expect(entry1Row.plain_text).toContain("Freshly re-rendered keyword");

    const entry1Fts = sqlite
      .prepare("SELECT plain_text FROM entries_fts WHERE entry_id = 1 AND locale = 'en'")
      .get() as { plain_text: string };
    expect(entry1Fts.plain_text).toContain("Freshly re-rendered keyword");

    // Admin batch 2 processes entry 2 and finishes with remaining: 0
    const batch2Res = await req("/v1/admin/entries/stale-renders/rerender", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ batchSize: 100 }),
    });
    expect(batch2Res.status).toBe(200);
    const batch2Body = (await batch2Res.json()) as RerenderStaleEntriesResponse;
    expect(batch2Body.processed).toBe(1);
    expect(batch2Body.failed).toBe(0);
    expect(batch2Body.remaining).toBe(0);
    expect(readCacheEpoch()).toBe(epochBefore + 3);

    // Calling again when nothing is stale returns processed: 0, cacheScope: "none", no epoch bump
    const epochAfterDone = readCacheEpoch();
    const idleRes = await req("/v1/admin/entries/stale-renders/rerender", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(idleRes.status).toBe(200);
    expect(idleRes.headers.get(CACHE_SCOPE_HEADER)).toBe("none");
    const idleBody = (await idleRes.json()) as RerenderStaleEntriesResponse;
    expect(idleBody).toMatchObject({
      processed: 0,
      failed: 0,
      remaining: 0,
      currentRenderVersion: RENDER_VERSION,
    });
    expect(readCacheEpoch()).toBe(epochAfterDone);
  });

  test("POST /stale-renders/rerender forwards markdownHooks provided by entries server plugin", async () => {
    const { sqlite, d1, now } = await setupStaleRendersEnv();
    sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (1, 'hooked', 'post', 'published', 1, 0, 1, ?, ?, ?)",
      )
      .run(now, now, now);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, render_version, render_mode, plain_text, sort_order, updated_at) VALUES (1, 'en', 'Hooked', '', 'hello TOKEN', '<p>old</p>', 1, 'edge-fallback', 'old', 0, ?)",
      )
      .run(now);

    const token = "rin_pat_hook_test";
    sqlite
      .prepare(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes_json, created_at) VALUES (1, 'hook', ?, 'rin_pat_h', '[\"*\"]', ?)",
      )
      .run(await sha256Hex(token), now);

    const entryRoutes = createEntryRoutes(undefined, () => ({
      afterRender: [(html) => html.replace("TOKEN", "TRANSFORMED_BY_HOOK")],
    }));
    const env = { DB: d1, JWT_SECRET: "hook-secret" } as unknown as RinEnv;
    const app = createApiApp({ plugins: [] });
    app.route("/v1/admin/entries", entryRoutes);

    const res = await app.fetch(
      new Request("https://rin.example/v1/admin/entries/stale-renders/rerender", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as RerenderStaleEntriesResponse;
    expect(body.processed).toBe(1);

    const row = sqlite
      .prepare("SELECT rendered_html FROM entry_translations WHERE entry_id = 1 AND locale = 'en'")
      .get() as { rendered_html: string };
    expect(row.rendered_html).toContain("TRANSFORMED_BY_HOOK");
  });
});
