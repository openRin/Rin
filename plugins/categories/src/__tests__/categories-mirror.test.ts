import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { buildCorePaths, classifyMirrorMutation } from "../../../r2-mirror/src/mirror/paths.ts";
import { prepareMirrorPlan } from "../../../r2-mirror/src/mirror/plan.ts";
import { CATEGORIES_MIGRATIONS } from "../migrations.ts";

function createMirrorTestEnv(categoriesEnabled: boolean) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "0000_init.sql",
    "0001_moment_translations.sql",
    "0002_entry_translation_order.sql",
    "0011_entry_password.sql",
    "0012_entry_pinned_at.sql",
    "0013_entries_discovery_perf_indexes.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, `../../../../migrations/${file}`), "utf8"));
  }
  if (categoriesEnabled) {
    for (const mig of CATEGORIES_MIGRATIONS) {
      sqlite.exec(mig.sql);
    }
  }
  sqlite.exec(`
    INSERT INTO users (id, username, email, display_name, password_hash, role)
    VALUES (1, 'admin', 'a@b.c', 'Admin', 'h', 'admin');
    INSERT INTO entries (id, slug, type, status, author_id, pinned, listed, published_at)
    VALUES (1, 'vue-guide', 'post', 'published', 1, 0, 1, '2026-01-01T00:00:00.000Z');
    INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order)
    VALUES (1, 'en', 'Vue Guide', 'Deep dive', 'Hello', '<p>Hello</p>', 'Hello', 0);
    INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES
      ('${SETTING_KEYS.I18N_CONFIG}', '{"defaultLocale":"en","enabledLocales":["en","zh-CN"],"showUntranslatedInList":true}', 1),
      ('${SETTING_KEYS.MODULES_STATES}', '{"tags":true,"categories":${categoriesEnabled ? "true" : "false"},"moments":false,"friends":false,"search":false}', 1);
  `);
  if (categoriesEnabled) {
    sqlite.exec(`
      INSERT INTO categories (id, slug, name, description, parent_id, sort_order)
      VALUES
        (1, 'tech', 'Engineering', 'Tech notes', NULL, 1),
        (2, 'vue', 'Vue 3', 'Frontend framework', 1, 1);
      UPDATE entries SET category_id = 2 WHERE id = 1;
    `);
  }

  const preparedSql: string[] = [];
  const rawD1 = createSqliteD1Mock(sqlite);
  const wrapClient = <T extends object>(client: T): T =>
    new Proxy(client, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (query: string) => {
            preparedSql.push(query);
            return (target as unknown as D1Database).prepare(query);
          };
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
  const d1 = wrapClient(rawD1);

  const stored = new Map<string, string>();
  const bucket = {
    get: async (key: string) => {
      const val = stored.get(key);
      return val !== undefined ? { text: async () => val } : null;
    },
    put: async (key: string, val: string) => {
      stored.set(key, String(val));
    },
    delete: async () => {},
    head: async () => null,
    list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
  } as unknown as R2Bucket;

  return {
    env: { DB: d1, SITE_BUCKET: bucket } as unknown as RinEnv,
    stored,
    preparedSql,
  };
}

describe("@openrin/plugin-categories R2 mirror integration", () => {
  test("executes 0 category queries and emits 0 category paths when disabled", async () => {
    const disabledPaths = buildCorePaths(["en", "zh-CN"], "en", 1, 10, { categories: false });
    expect(disabledPaths).not.toContain("/categories");
    expect(disabledPaths).not.toContain("/zh-cn/categories");

    const { env, stored, preparedSql } = createMirrorTestEnv(false);
    const fullPlan = await prepareMirrorPlan(env, { scope: "full" });
    expect(fullPlan).not.toBeNull();
    expect(fullPlan!.pathsToWrite.some((p) => p.includes("/categories"))).toBe(false);
    expect(preparedSql.some((q) => /\bcategories\b/i.test(q))).toBe(false);

    preparedSql.length = 0;
    stored.set(
      "_rin_mirror_manifest.json",
      JSON.stringify({
        epoch: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        keys: ["index.html", "post/vue-guide/index.html"],
        entryKeys: { "1": ["post/vue-guide/index.html"] },
      }),
    );
    const entryPlan = await prepareMirrorPlan(env, { scope: "entry", entryId: 1 });
    expect(entryPlan).not.toBeNull();
    expect(entryPlan!.pathsToWrite.some((p) => p.includes("/categories"))).toBe(false);
    expect(preparedSql.some((q) => /\bcategories\b/i.test(q))).toBe(false);
  });

  test("includes categories cleanly in full and incremental mirror plans when enabled", async () => {
    expect(classifyMirrorMutation("/api/v1/admin/categories", "POST", null)).toEqual({
      scope: "full",
    });
    expect(classifyMirrorMutation("/api/v1/admin/categories/5", "DELETE", null)).toEqual({
      scope: "full",
    });

    const enabledPaths = buildCorePaths(["en", "zh-CN"], "en", 1, 10, { categories: true });
    expect(enabledPaths).toContain("/categories");
    expect(enabledPaths).toContain("/zh-cn/categories");

    const { env, stored } = createMirrorTestEnv(true);
    const fullPlan = await prepareMirrorPlan(env, { scope: "full" });
    expect(fullPlan).not.toBeNull();
    expect(fullPlan!.pathsToWrite).toContain("/categories");
    expect(fullPlan!.pathsToWrite).toContain("/zh-cn/categories");
    expect(fullPlan!.pathsToWrite).toContain("/categories/tech");
    expect(fullPlan!.pathsToWrite).toContain("/zh-cn/categories/tech");
    expect(fullPlan!.pathsToWrite).toContain("/categories/vue");
    expect(fullPlan!.pathsToWrite).toContain("/zh-cn/categories/vue");

    stored.set(
      "_rin_mirror_manifest.json",
      JSON.stringify({
        epoch: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        keys: ["index.html", "categories/index.html", "post/vue-guide/index.html"],
        entryKeys: { "1": ["post/vue-guide/index.html"] },
      }),
    );
    const entryPlan = await prepareMirrorPlan(env, { scope: "entry", entryId: 1 });
    expect(entryPlan).not.toBeNull();
    expect(entryPlan!.pathsToWrite).toContain("/categories");
    expect(entryPlan!.pathsToWrite).toContain("/categories/tech");
    expect(entryPlan!.pathsToWrite).toContain("/categories/vue");
  });
});
