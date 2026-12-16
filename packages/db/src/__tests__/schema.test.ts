import { Database, type SQLQueryBindings } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  deleteRow,
  findMany,
  findOne,
  insertRow,
  prepInsert,
  prepUpdate,
  queryAll,
  sql,
  updateRow,
} from "../index.ts";

function createTestD1(sqlite: Database): D1Database {
  const wrapStmt = (query: string, bound: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...values: unknown[]) => wrapStmt(query, values),
      first: async <T = unknown>() =>
        (sqlite.prepare(query).get(...(bound as SQLQueryBindings[])) as T | undefined) ?? null,
      run: async () => {
        sqlite.prepare(query).run(...(bound as SQLQueryBindings[]));
        return { success: true, results: [], meta: {} };
      },
      all: async <T = unknown>() => ({
        success: true,
        results: sqlite.prepare(query).all(...(bound as SQLQueryBindings[])) as T[],
        meta: {},
      }),
      raw: async () => [],
    }) as unknown as D1PreparedStatement;

  return {
    prepare: (query: string) => wrapStmt(query),
    dump: async () => new ArrayBuffer(0),
    batch: async <T = unknown>(stmts: D1PreparedStatement[]) =>
      Promise.all(stmts.map((s) => s.all<T>())),
    exec: async (query: string) => {
      sqlite.exec(query);
      return { count: 0, duration: 0 };
    },
    withSession: () => createTestD1(sqlite),
  } as unknown as D1Database;
}

function setupMemoryDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "../../migrations/0000_init.sql",
    "../../migrations/0001_moment_translations.sql",
    "../../migrations/0002_entry_translation_order.sql",
    "../../migrations/0003_analytics_timeseries.sql",
    "../../migrations/0005_media_variants.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
  }
  return { sqlite, db: createTestD1(sqlite) };
}

describe("@openrin/db SQL migrations & Micro-DB framework", () => {
  test("migrations execute cleanly and support inserts + FTS5 search", () => {
    const { sqlite } = setupMemoryDb();
    const user = sqlite
      .prepare(
        "INSERT INTO users (username, display_name, role, status) VALUES ('admin', 'Admin', 'admin', 'active') RETURNING id",
      )
      .get() as { id: number };
    expect(user.id).toBe(1);

    const entry = sqlite
      .prepare(
        "INSERT INTO entries (slug, type, status, author_id) VALUES ('hello-rin', 'post', 'published', ?) RETURNING id, slug",
      )
      .get(user.id) as { id: number; slug: string };
    expect(entry.slug).toBe("hello-rin");

    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text) VALUES (?, 'en', 'Hello Rin', 'Edge native blog', '# Hello', '<h1>Hello</h1>', 'Hello Edge native blog')",
      )
      .run(entry.id);

    sqlite
      .prepare(
        "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, 'en', 'Hello Rin', 'Edge native blog', 'Hello Edge native blog')",
      )
      .run(entry.id);

    const hits = sqlite
      .prepare("SELECT entry_id, locale, title FROM entries_fts WHERE entries_fts MATCH ?")
      .all("Edge") as Array<{ entry_id: number; locale: string; title: string }>;

    expect(hits).toHaveLength(1);
    expect(hits[0]?.entry_id).toBe(entry.id);
    expect(hits[0]?.locale).toBe("en");
  });

  test("Micro-DB CRUD, sql tagged template, and batch operations", async () => {
    const { db } = setupMemoryDb();

    const alice = await insertRow(db, "users", {
      username: "alice",
      display_name: "Alice",
      role: "admin",
      status: "active",
      email: null,
    });
    expect(alice.id).toBe(1);
    expect(alice.email).toBeNull();

    const found = await findOne(db, "users", { username: "alice", email: null });
    expect(found?.display_name).toBe("Alice");

    const updated = await updateRow(
      db,
      "users",
      { display_name: "Alice W.", email: undefined, avatar_url: "/a.png" },
      { id: alice.id },
    );
    expect(updated?.display_name).toBe("Alice W.");
    expect(updated?.avatar_url).toBe("/a.png");

    await db.batch([
      prepInsert(db, "tags", { slug: "ts", name: "TypeScript" }),
      prepInsert(db, "tags", { slug: "cf", name: "Cloudflare" }),
      prepUpdate(db, "users", { role: "editor" }, { id: alice.id }),
    ]);

    const tags = await findMany(db, "tags", { orderBy: "id ASC", limit: 10 });
    expect(tags.map((t) => t.slug)).toEqual(["ts", "cf"]);

    const inHits = await queryAll<{ slug: string }>(
      db,
      sql`SELECT slug FROM tags WHERE slug IN ${sql.in(["cf", "missing"])} ORDER BY id ASC`,
    );
    expect(inHits.map((t) => t.slug)).toEqual(["cf"]);

    const emptyIn = await queryAll<{ slug: string }>(
      db,
      sql`SELECT slug FROM tags WHERE slug IN ${sql.in([])}`,
    );
    expect(emptyIn).toEqual([]);

    const deleted = await deleteRow(db, "tags", { slug: "ts" });
    expect(deleted?.slug).toBe("ts");
    expect(await findOne(db, "tags", { slug: "ts" })).toBeNull();
  });

  test("0004_default_show_untranslated enables showUntranslatedInList and bumps cache epoch", () => {
    const { sqlite } = setupMemoryDb();
    sqlite.prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)").run(
      "i18n.config",
      JSON.stringify({
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        showUntranslatedInList: false,
      }),
    );
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)")
      .run("cache.epoch", "1");

    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, "../../migrations/0004_default_show_untranslated.sql"),
        "utf8",
      ),
    );

    const i18nRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'i18n.config'")
      .get() as { value_json: string };
    const parsed = JSON.parse(i18nRow.value_json) as { showUntranslatedInList: unknown };
    expect(parsed.showUntranslatedInList).toBe(true);

    const epochRow = sqlite
      .prepare("SELECT value_json FROM site_settings WHERE key = 'cache.epoch'")
      .get() as { value_json: string };
    expect(epochRow.value_json).toBe("2");
  });
});
