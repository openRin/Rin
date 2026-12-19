import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fetchPublishedEntriesBatchFast } from "@openrin/blog-core/fast-reader";
import { createApiApp } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  createMockTaskQueue,
  TEST_BUILTIN_PLUGINS,
} from "../../../../tests/server/test-plugins.ts";

async function setupDb() {
  const sqlite = new Database(":memory:");
  for (const name of [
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
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, "../../../../migrations", name), "utf8"));
  }

  const now = "2026-12-01T00:00:00.000Z";
  const passwordHash = await hashPassword("admin123456");
  sqlite
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, role, status, created_at, updated_at) VALUES (1, 'admin', 'Admin', ?, 'admin', 'active', ?, ?)",
    )
    .run(passwordHash, now, now);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES ('site.initialized', 'true', 1, ?)",
    )
    .run(now);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, pinned, pinned_at, listed, published_at, created_at, updated_at) VALUES (1, 'post-june', 'post', 'published', 1, 1, '2026-06-20T00:00:00.000Z', 1, '2026-06-20T00:00:00.000Z', '2026-06-20T00:00:00.000Z', '2026-06-20T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, author_id, pinned, pinned_at, listed, published_at, created_at, updated_at) VALUES (2, 'post-nov', 'post', 'published', 1, 1, '2026-11-06T00:00:00.000Z', 1, '2026-11-06T00:00:00.000Z', '2026-11-06T00:00:00.000Z', '2026-11-06T00:00:00.000Z')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, toc_json, sort_order, updated_at) VALUES (1, 'zh-CN', 'June Post', '', 'body', '<p>body</p>', 'body', '[]', 0, '2026-06-20T00:00:00.000Z'), (2, 'zh-CN', 'Nov Post', '', 'body', '<p>body</p>', 'body', '[]', 0, '2026-11-06T00:00:00.000Z')",
    )
    .run();

  const d1 = createSqliteD1Mock(sqlite);
  const app = createApiApp({ plugins: TEST_BUILTIN_PLUGINS });
  const env = { DB: d1, JWT_SECRET: "test-secret", TASK_QUEUE: createMockTaskQueue().binding };
  const loginRes = await app.fetch(
    new Request("http://localhost/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin123456", mode: "cookie" }),
    }),
    env,
  );
  const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { sqlite, d1, app, env, cookie };
}

describe("pinned_at sort order (#660)", () => {
  test("unpinning and re-pinning an older post moves it ahead of a newer pinned post", async () => {
    const { sqlite, d1, app, env, cookie } = await setupDb();

    // Initially Nov (pinned_at 2026-11-06) precedes June (pinned_at 2026-06-20)
    const initial = await fetchPublishedEntriesBatchFast(d1, {
      type: "post",
      pagination: { limit: 10, offset: 0, locale: "zh-CN" },
    });
    expect(initial.mapEntries("zh-CN").items.map((e) => e.slug)).toEqual(["post-nov", "post-june"]);

    // Unpin June -> pinned_at cleared
    const unpinRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries/1", {
        method: "PATCH",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: false }),
      }),
      env,
    );
    expect(unpinRes.status).toBe(200);
    const afterUnpin = sqlite
      .prepare("SELECT pinned, pinned_at FROM entries WHERE id = 1")
      .get() as {
      pinned: number;
      pinned_at: string | null;
    };
    expect(afterUnpin.pinned).toBe(0);
    expect(afterUnpin.pinned_at).toBeNull();

    // Re-pin June -> gets newer pinned_at and moves ahead of Nov
    const repinRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries/1", {
        method: "PATCH",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: true }),
      }),
      env,
    );
    expect(repinRes.status).toBe(200);

    const afterRepin = await fetchPublishedEntriesBatchFast(d1, {
      type: "post",
      pagination: { limit: 10, offset: 0, locale: "zh-CN" },
    });
    expect(afterRepin.mapEntries("zh-CN").items.map((e) => e.slug)).toEqual([
      "post-june",
      "post-nov",
    ]);

    // Editing Nov while staying pinned preserves its original pinned_at (June stays first)
    const editRes = await app.fetch(
      new Request("http://localhost/v1/admin/entries/2", {
        method: "PUT",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "post-nov",
          type: "post",
          status: "published",
          pinned: true,
          listed: true,
          translations: [{ locale: "zh-CN", title: "Nov Edited", summary: "", contentMd: "body" }],
        }),
      }),
      env,
    );
    expect(editRes.status).toBe(200);
    const novRow = sqlite.prepare("SELECT pinned_at FROM entries WHERE id = 2").get() as {
      pinned_at: string | null;
    };
    expect(novRow.pinned_at).toBe("2026-11-06T00:00:00.000Z");

    const afterEdit = await fetchPublishedEntriesBatchFast(d1, {
      type: "post",
      pagination: { limit: 10, offset: 0, locale: "zh-CN" },
    });
    expect(afterEdit.mapEntries("zh-CN").items.map((e) => e.slug)).toEqual([
      "post-june",
      "post-nov",
    ]);

    // Bulk unpin June -> Nov becomes first again
    const bulkUnpin = await app.fetch(
      new Request("http://localhost/v1/admin/entries/batch", {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unpin", ids: [1] }),
      }),
      env,
    );
    expect(bulkUnpin.status).toBe(200);
    const afterBulk = await fetchPublishedEntriesBatchFast(d1, {
      type: "post",
      pagination: { limit: 10, offset: 0, locale: "zh-CN" },
    });
    expect(afterBulk.mapEntries("zh-CN").items.map((e) => e.slug)).toEqual([
      "post-nov",
      "post-june",
    ]);
  });
});
