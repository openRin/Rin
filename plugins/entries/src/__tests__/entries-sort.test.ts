import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminEntryListItemDTO } from "@openrin/blog-core/contracts";
import { createApiApp } from "@openrin/server";
import { hashPassword } from "@openrin/server/crypto";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  createMockTaskQueue,
  TEST_BUILTIN_PLUGINS,
} from "../../../../tests/server/test-plugins.ts";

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
];

async function setupDb(includePinnedAt = true) {
  const sqlite = new Database(":memory:");
  const migrations = includePinnedAt
    ? [...BASE_MIGRATIONS, "0012_entry_pinned_at.sql"]
    : BASE_MIGRATIONS;
  for (const name of migrations) {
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

  const insertEntry = includePinnedAt
    ? sqlite.prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, pinned_at, listed, published_at, created_at, updated_at) VALUES (?, ?, 'post', ?, 1, ?, ?, 1, ?, ?, ?)",
      )
    : sqlite.prepare(
        "INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at, created_at, updated_at) VALUES (?, ?, 'post', ?, 1, ?, 1, ?, ?, ?)",
      );

  const rows: Array<{
    id: number;
    slug: string;
    status: string;
    pinned: number;
    pinnedAt: string | null;
    publishedAt: string | null;
    createdAt: string;
    updatedAt: string;
  }> = [
    {
      id: 1,
      slug: "old-created-recently-updated",
      status: "published",
      pinned: 0,
      pinnedAt: null,
      publishedAt: "2026-02-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: 2,
      slug: "new-created-old-updated",
      status: "published",
      pinned: 0,
      pinnedAt: null,
      publishedAt: "2026-06-01T00:00:00.000Z",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-02T00:00:00.000Z",
    },
    {
      id: 3,
      slug: "draft-null-published",
      status: "draft",
      pinned: 0,
      pinnedAt: null,
      publishedAt: null,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-05T00:00:00.000Z",
    },
    {
      id: 4,
      slug: "pinned-entry",
      status: "published",
      pinned: 1,
      pinnedAt: "2026-03-01T00:00:00.000Z",
      publishedAt: "2026-01-10T00:00:00.000Z",
      createdAt: "2026-01-10T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
    },
  ];

  const insertTr = sqlite.prepare(
    "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, toc_json, sort_order, updated_at) VALUES (?, 'zh-CN', ?, '', 'body', '<p>body</p>', 'body', '[]', 0, ?)",
  );

  for (const r of rows) {
    if (includePinnedAt) {
      insertEntry.run(
        r.id,
        r.slug,
        r.status,
        r.pinned,
        r.pinnedAt,
        r.publishedAt,
        r.createdAt,
        r.updatedAt,
      );
    } else {
      insertEntry.run(r.id, r.slug, r.status, r.pinned, r.publishedAt, r.createdAt, r.updatedAt);
    }
    insertTr.run(r.id, r.slug, r.updatedAt);
  }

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

  async function list(qs = "") {
    const res = await app.fetch(
      new Request(`http://localhost/v1/admin/entries${qs}`, {
        headers: { cookie },
      }),
      env,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as { items: AdminEntryListItemDTO[]; total: number };
  }

  return { list };
}

describe("admin entries sort order (#798)", () => {
  test("supports updated (default), created, and published sorting with pinned first", async () => {
    const { list } = await setupDb(true);

    const defaultRes = await list("?limit=10&offset=0");
    expect(defaultRes.items.map((e) => e.slug)).toEqual([
      "pinned-entry",
      "old-created-recently-updated",
      "new-created-old-updated",
      "draft-null-published",
    ]);
    expect(defaultRes.items[1]?.createdAt).toBe("2026-01-01T00:00:00.000Z");

    const createdRes = await list("?limit=10&offset=0&sort=created");
    expect(createdRes.items.map((e) => e.slug)).toEqual([
      "pinned-entry",
      "new-created-old-updated",
      "draft-null-published",
      "old-created-recently-updated",
    ]);

    const publishedRes = await list("?limit=10&offset=0&sort=published");
    expect(publishedRes.items.map((e) => e.slug)).toEqual([
      "pinned-entry",
      "draft-null-published",
      "new-created-old-updated",
      "old-created-recently-updated",
    ]);

    const invalidRes = await list("?limit=10&offset=0&sort=invalid_col;DROP+TABLE+entries");
    expect(invalidRes.items.map((e) => e.slug)).toEqual(defaultRes.items.map((e) => e.slug));
  });

  test("supports paginated and unpaginated sort=created and missing pinned_at fallback", async () => {
    const { list } = await setupDb(true);

    const unpaginated = await list("?sort=created");
    expect(unpaginated.items.map((e) => e.slug)).toEqual([
      "pinned-entry",
      "new-created-old-updated",
      "draft-null-published",
      "old-created-recently-updated",
    ]);

    const page1 = await list("?limit=2&offset=0&sort=created");
    expect(page1.total).toBe(4);
    expect(page1.items.map((e) => e.slug)).toEqual(["pinned-entry", "new-created-old-updated"]);

    const legacy = await setupDb(false);
    const legacyCreated = await legacy.list("?limit=10&offset=0&sort=created");
    expect(legacyCreated.items.map((e) => e.slug)).toEqual([
      "pinned-entry",
      "new-created-old-updated",
      "draft-null-published",
      "old-created-recently-updated",
    ]);
  });
});
