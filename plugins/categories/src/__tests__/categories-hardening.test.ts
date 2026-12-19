import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { EntrySummaryDTO } from "@openrin/blog-core/contracts";
import { createApiApp, type RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import {
  createMockTaskQueue,
  drainMockTaskQueue,
  TEST_BUILTIN_PLUGINS,
} from "../../../../tests/server/test-plugins.ts";
import { MAX_CATEGORY_IN_PARAMS } from "../lib/sql.ts";

const ROOT_MIGRATIONS = [
  "0000_init.sql",
  "0001_moment_translations.sql",
  "0002_entry_translation_order.sql",
  "0005_media_variants.sql",
  "0006_plugin_storage.sql",
  "0011_entry_password.sql",
  "0012_entry_pinned_at.sql",
  "0013_entries_discovery_perf_indexes.sql",
];

function wrapD1WithBindSpy(raw: D1Database): {
  db: D1Database;
  maxBoundParams: () => number;
} {
  let maxParams = 0;
  const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop, receiver) {
        if (prop === "bind") {
          return (...args: unknown[]) => {
            if (args.length > maxParams) maxParams = args.length;
            return wrapStmt(target.bind(...args));
          };
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === "function" ? val.bind(target) : val;
      },
    });
  const wrapClient = <T extends object>(client: T): T =>
    new Proxy(client, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (query: string) => wrapStmt((target as unknown as D1Database).prepare(query));
        }
        if (prop === "withSession") {
          return (...args: unknown[]) =>
            wrapClient(
              (target as unknown as { withSession: (...a: unknown[]) => object }).withSession(
                ...args,
              ),
            );
        }
        const val = Reflect.get(target, prop, receiver);
        return typeof val === "function" ? val.bind(target) : val;
      },
    });
  const db = wrapClient(raw);
  return { db, maxBoundParams: () => maxParams };
}

describe("@openrin/plugin-categories hardening", () => {
  test("handles >80 descendant categories cleanly under D1 <=80 bound-param limit and rejects XSS slugs", async () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    for (const file of ROOT_MIGRATIONS) {
      sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../../migrations/${file}`), "utf8"));
    }
    const spy = wrapD1WithBindSpy(createSqliteD1Mock(sqlite));
    const queue = createMockTaskQueue();
    const env: RinEnv = { DB: spy.db, TASK_QUEUE: queue.binding };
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
    const { accessToken } = (await setupRes.json()) as { accessToken: string };
    const authHeaders = {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    };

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

    // Reject invalid/XSS/path-traversal slugs
    for (const badSlug of ["../etc", "<script>", "a/b", "hello world"]) {
      const badRes = await req("/v1/admin/categories", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ name: "Bad", slug: badSlug }),
      });
      expect(badRes.status).toBe(400);
    }

    // Seed 1 root category + 100 direct children (101 descendant IDs > 80)
    sqlite.exec(
      "INSERT INTO categories (id, slug, name, parent_id, sort_order) VALUES (1, 'root-cat', 'Root', NULL, 0);",
    );
    for (let i = 2; i <= 101; i++) {
      sqlite
        .prepare(
          "INSERT INTO categories (id, slug, name, parent_id, sort_order) VALUES (?, ?, ?, 1, ?)",
        )
        .run(i, `sub-${i}`, `Sub ${i}`, i);
    }

    const postRes = await req("/v1/admin/entries", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        slug: "deep-leaf-post",
        type: "post",
        status: "published",
        listed: true,
        categoryId: 101,
        translations: [{ locale: "en", title: "Deep Leaf", summary: "S", contentMd: "Body" }],
      }),
    });
    expect(postRes.status).toBe(201);
    await drainMockTaskQueue(queue, env);

    // Public category detail across 101 descendant IDs
    const pubRes = await req("/v1/categories/root-cat");
    expect(pubRes.status).toBe(200);
    const pubBody = (await pubRes.json()) as { items: EntrySummaryDTO[]; total: number };
    expect(pubBody.total).toBe(1);
    expect(pubBody.items[0]?.slug).toBe("deep-leaf-post");

    // Admin entry list filter across 101 descendant IDs
    const adminFilterRes = await req("/v1/admin/entries?category=root-cat", {
      headers: authHeaders,
    });
    expect(adminFilterRes.status).toBe(200);
    const adminBody = (await adminFilterRes.json()) as {
      items: Array<{ slug: string }>;
      total: number;
    };
    expect(adminBody.total).toBe(1);
    expect(adminBody.items[0]?.slug).toBe("deep-leaf-post");

    // Every single SQL statement executed stayed well within <= 80 bound params
    expect(spy.maxBoundParams()).toBeLessThanOrEqual(MAX_CATEGORY_IN_PARAMS);

    // Atomic DELETE safely handles corrupted self-parenting row without FK failure
    sqlite.exec("PRAGMA foreign_keys = OFF;");
    sqlite.exec("UPDATE categories SET parent_id = 1 WHERE id = 1;");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const delRes = await req("/v1/admin/categories/1", {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delRes.status).toBe(200);
    const childAfter = sqlite.prepare("SELECT parent_id FROM categories WHERE id = 2").get() as {
      parent_id: number | null;
    };
    expect(childAfter.parent_id).toBeNull();
  });
});
