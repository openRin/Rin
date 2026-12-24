import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { repairDanglingCategoryForeignKey } from "@openrin/blog-core";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  createMockTaskQueue,
  drainMockTaskQueue,
  TEST_BUILTIN_PLUGINS,
} from "../../../../tests/server/test-plugins.ts";

const ROOT_MIGRATIONS = [
  "0000_init.sql",
  "0001_moment_translations.sql",
  "0002_entry_translation_order.sql",
  "0005_media_variants.sql",
  "0006_plugin_storage.sql",
  "0011_entry_password.sql",
  "0012_entry_pinned_at.sql",
  "0013_entries_discovery_perf_indexes.sql",
  "0017_entry_raw_html.sql",
];

function createTestHarness() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of ROOT_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../../migrations/${file}`), "utf8"));
  }
  const d1 = createSqliteD1Mock(sqlite);
  const queue = createMockTaskQueue();
  const env: RinEnv = { DB: d1, TASK_QUEUE: queue.binding };
  const api = createApiApp({
    plugins: TEST_BUILTIN_PLUGINS,
    themes: [
      {
        id: "classic",
        name: "Rin Classic",
        version: "1.0.0",
        description: "Default",
        settingsSchema: [],
      },
    ],
  });
  const req = (path: string, init?: RequestInit) =>
    api.fetch(new Request(`https://rin.example${path}`, init), env);
  return { sqlite, d1, queue, env, req };
}

async function setupAdmin(req: (path: string, init?: RequestInit) => Promise<Response>) {
  const setupRes = await req("/v1/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      siteName: "Rin Test",
      siteDescription: "Edge blog",
      defaultLocale: "en",
      username: "admin",
      password: "Password123!",
      mode: "token",
    }),
  });
  expect(setupRes.status).toBe(201);
  const { accessToken } = (await setupRes.json()) as { accessToken: string };
  return {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };
}

function getEntriesSql(sqlite: Database): string {
  const row = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'entries'")
    .get() as { sql: string } | null;
  return row?.sql ?? "";
}

function getCategoryIndexNames(sqlite: Database): string[] {
  const rows = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'entries' AND sql LIKE '%category_id%' ORDER BY name ASC",
    )
    .all() as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

function tableExists(sqlite: Database, name: string): boolean {
  return Boolean(
    sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
  );
}

function seedLegacyBrokenState(
  sqlite: Database,
  options: { dropCategoriesTable: boolean; assignCategory?: boolean },
) {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      parent_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX IF NOT EXISTS categories_parent_idx ON categories (parent_id);
    CREATE INDEX IF NOT EXISTS categories_sort_idx ON categories (sort_order, id);
    ALTER TABLE entries ADD COLUMN category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS entries_category_idx ON entries (category_id, type, status, listed, published_at);
    CREATE INDEX IF NOT EXISTS entries_category_public_feed_idx
      ON entries (type, category_id, pinned DESC, pinned_at DESC, published_at DESC, id DESC)
      WHERE category_id IS NOT NULL AND status = 'published' AND listed = 1;
    CREATE INDEX IF NOT EXISTS entries_category_lookup_idx
      ON entries (category_id, type)
      WHERE category_id IS NOT NULL;
    INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name) VALUES ('categories', 'categories');
    INSERT OR IGNORE INTO d1_migrations (name) VALUES
      ('plugin:categories:0001_init_categories.sql'),
      ('plugin:categories:0002_category_perf_indexes.sql');
  `);

  if (options.assignCategory) {
    sqlite.exec("INSERT INTO categories (id, slug, name) VALUES (1, 'tech', 'Tech');");
  }

  // Seed one existing entry while categories still exists
  sqlite.exec(
    `INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, category_id)
     VALUES (1, 'seed-post', 'post', 'draft', 1, 0, 1, ${options.assignCategory ? 1 : "NULL"});
     INSERT INTO entry_translations (entry_id, locale, title, summary, content_md)
     VALUES (1, 'en', 'Seed Post', 'Summary', 'Body');`,
  );

  if (options.dropCategoriesTable) {
    sqlite.exec("DROP TABLE categories;");
  }
}

describe("@openrin/plugin-categories FK cleanup & self-heal", () => {
  test("fresh install adds entries.category_id without a cross-table FK to categories", async () => {
    const { sqlite, req } = createTestHarness();
    const authHeaders = await setupAdmin(req);

    expect(
      (
        await req("/v1/admin/modules", {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ modules: { categories: true } }),
        })
      ).status,
    ).toBe(200);
    expect(
      (await req("/v1/admin/migrations/apply", { method: "POST", headers: authHeaders })).status,
    ).toBe(200);

    const ddl = getEntriesSql(sqlite);
    expect(ddl).toMatch(/\bcategory_id\b/i);
    expect(ddl).not.toMatch(/\bREFERENCES\s+["'`[]?categories\b/i);
    expect(tableExists(sqlite, "categories")).toBe(true);
  });

  test("purging legacy categories drops FK column/indexes, unblocks all entry writes, and allows clean re-enable", async () => {
    const { sqlite, queue, env, req } = createTestHarness();
    const authHeaders = await setupAdmin(req);

    seedLegacyBrokenState(sqlite, { dropCategoriesTable: false, assignCategory: true });
    expect(getEntriesSql(sqlite)).toMatch(/\bREFERENCES\s+categories\b/i);
    expect(getCategoryIndexNames(sqlite)).toEqual([
      "entries_category_idx",
      "entries_category_lookup_idx",
      "entries_category_public_feed_idx",
    ]);

    // Ensure module is disabled before purging
    expect(
      (
        await req("/v1/admin/modules", {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ modules: { categories: false } }),
        })
      ).status,
    ).toBe(200);

    const purgeRes = await req("/v1/admin/plugins/categories/data", {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(purgeRes.status).toBe(200);

    expect(tableExists(sqlite, "categories")).toBe(false);
    expect(getEntriesSql(sqlite)).not.toMatch(/\bcategory_id\b/i);
    expect(getCategoryIndexNames(sqlite)).toEqual([]);

    // POST, PUT, PATCH, batch, DELETE all succeed after purge
    const createRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "after-purge",
        type: "post",
        status: "draft",
        listed: false,
        translations: [{ locale: "en", title: "After Purge", summary: "S", contentMd: "Hello" }],
      }),
    });
    expect(createRes.status).toBe(201);
    const { id: createdId } = (await createRes.json()) as { id: number };
    await drainMockTaskQueue(queue, env);

    const updateRes = await req(`/v1/admin/entries/${createdId}`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "after-purge",
        type: "post",
        status: "draft",
        listed: false,
        translations: [
          { locale: "en", title: "After Purge Updated", summary: "S2", contentMd: "Updated" },
        ],
      }),
    });
    expect(updateRes.status).toBe(200);

    const patchRes = await req(`/v1/admin/entries/${createdId}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ pinned: true }),
    });
    expect(patchRes.status).toBe(200);

    const batchRes = await req("/v1/admin/entries/batch", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ action: "unpin", ids: [createdId] }),
    });
    expect(batchRes.status).toBe(200);

    const deleteRes = await req(`/v1/admin/entries/${createdId}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(deleteRes.status).toBe(200);

    // Re-enable categories + apply migrations + create/assign category cleanly
    expect(
      (
        await req("/v1/admin/modules", {
          method: "PATCH",
          headers: authHeaders,
          body: JSON.stringify({ modules: { categories: true } }),
        })
      ).status,
    ).toBe(200);
    expect(
      (await req("/v1/admin/migrations/apply", { method: "POST", headers: authHeaders })).status,
    ).toBe(200);

    const ddlAfterReenable = getEntriesSql(sqlite);
    expect(ddlAfterReenable).toMatch(/\bcategory_id\b/i);
    expect(ddlAfterReenable).not.toMatch(/\bREFERENCES\s+categories\b/i);

    const catRes = await req("/v1/admin/categories", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Notes", slug: "notes" }),
    });
    expect(catRes.status).toBe(201);
    const { category } = (await catRes.json()) as { category: { id: number } };

    const assignedRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "re-enabled-post",
        type: "post",
        status: "published",
        listed: true,
        categoryId: category.id,
        translations: [{ locale: "en", title: "Re-enabled", summary: "S", contentMd: "Body" }],
      }),
    });
    expect(assignedRes.status).toBe(201);
    const row = sqlite
      .prepare("SELECT category_id FROM entries WHERE slug = 're-enabled-post'")
      .get() as { category_id: number | null };
    expect(row.category_id).toBe(category.id);
  });

  test("POST /v1/admin/entries self-heals dangling categories FK on already-broken DB", async () => {
    const { sqlite, queue, env, req } = createTestHarness();
    const authHeaders = await setupAdmin(req);
    seedLegacyBrokenState(sqlite, { dropCategoriesTable: true });

    const res = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "self-healed-post",
        type: "post",
        status: "draft",
        listed: false,
        translations: [{ locale: "en", title: "Self Healed", summary: "S", contentMd: "Body" }],
      }),
    });
    expect(res.status).toBe(201);
    await drainMockTaskQueue(queue, env);

    expect(getEntriesSql(sqlite)).not.toMatch(/\bcategory_id\b/i);
    expect(getCategoryIndexNames(sqlite)).toEqual([]);
    const saved = sqlite
      .prepare("SELECT slug FROM entries WHERE slug = 'self-healed-post'")
      .get() as { slug: string } | null;
    expect(saved?.slug).toBe("self-healed-post");
  });

  test("DELETE and POST /batch (delete) self-heal dangling categories FK; PUT/PATCH succeed cleanly", async () => {
    // PUT (does not modify category_id, so SQLite allows the update cleanly)
    {
      const { sqlite, queue, env, req } = createTestHarness();
      const authHeaders = await setupAdmin(req);
      seedLegacyBrokenState(sqlite, { dropCategoriesTable: true });
      const res = await req("/v1/admin/entries/1", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          slug: "seed-post",
          type: "post",
          status: "draft",
          listed: false,
          translations: [{ locale: "en", title: "Updated Seed", summary: "S", contentMd: "B" }],
        }),
      });
      expect(res.status).toBe(200);
      await drainMockTaskQueue(queue, env);
    }

    // PATCH (does not modify category_id, so SQLite allows the update cleanly)
    {
      const { sqlite, req } = createTestHarness();
      const authHeaders = await setupAdmin(req);
      seedLegacyBrokenState(sqlite, { dropCategoriesTable: true });
      const res = await req("/v1/admin/entries/1", {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ pinned: true }),
      });
      expect(res.status).toBe(200);
    }

    // DELETE (triggers SQLite FK check -> self-heals and deletes cleanly)
    {
      const { sqlite, req } = createTestHarness();
      const authHeaders = await setupAdmin(req);
      seedLegacyBrokenState(sqlite, { dropCategoriesTable: true });
      const res = await req("/v1/admin/entries/1", {
        method: "DELETE",
        headers: authHeaders,
      });
      expect(res.status).toBe(200);
      expect(getEntriesSql(sqlite)).not.toMatch(/\bcategory_id\b/i);
      expect(getCategoryIndexNames(sqlite)).toEqual([]);
    }

    // POST /batch delete (triggers SQLite FK check -> self-heals and deletes cleanly)
    {
      const { sqlite, req } = createTestHarness();
      const authHeaders = await setupAdmin(req);
      seedLegacyBrokenState(sqlite, { dropCategoriesTable: true });
      const res = await req("/v1/admin/entries/batch", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ action: "delete", ids: [1] }),
      });
      expect(res.status).toBe(200);
      expect(getEntriesSql(sqlite)).not.toMatch(/\bcategory_id\b/i);
      expect(getCategoryIndexNames(sqlite)).toEqual([]);
    }
  });

  test("repairDanglingCategoryForeignKey is a no-op when categories table exists", async () => {
    const { sqlite, d1, req } = createTestHarness();
    await setupAdmin(req);
    seedLegacyBrokenState(sqlite, { dropCategoriesTable: false, assignCategory: true });

    const repaired = await repairDanglingCategoryForeignKey(d1);
    expect(repaired).toBe(false);
    expect(tableExists(sqlite, "categories")).toBe(true);
    expect(getEntriesSql(sqlite)).toMatch(/\bREFERENCES\s+categories\b/i);
    const row = sqlite.prepare("SELECT category_id FROM entries WHERE id = 1").get() as {
      category_id: number | null;
    };
    expect(row.category_id).toBe(1);
  });
});
