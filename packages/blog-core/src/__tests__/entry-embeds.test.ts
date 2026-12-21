import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  deleteEntryEmbeds,
  findPublishedEntriesByEmbed,
  syncEntryEmbeds,
} from "../entries/entry-embeds.ts";

function createTestD1(withEmbedTable = true): { db: D1Database; sqlite: Database } {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL DEFAULT 'post',
      status TEXT NOT NULL DEFAULT 'draft',
      published_at TEXT,
      updated_at TEXT NOT NULL DEFAULT '2026-12-21T00:00:00.000Z'
    );
    CREATE TABLE entry_translations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL,
      locale TEXT NOT NULL,
      title TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
  `);
  if (withEmbedTable) {
    sqlite.exec(`
      CREATE TABLE entry_embeds (
        entry_id INTEGER NOT NULL,
        embed_type TEXT NOT NULL,
        embed_key TEXT NOT NULL,
        PRIMARY KEY (entry_id, embed_type, embed_key)
      );
      CREATE INDEX idx_entry_embeds_lookup ON entry_embeds (embed_type, embed_key, entry_id);
    `);
  }

  const wrap = (sql: string, args: unknown[] = []) => ({
    bind: (...next: unknown[]) => wrap(sql, next),
    all: async () => ({ results: sqlite.query(sql).all(...(args as never[])) }),
    first: async () => sqlite.query(sql).get(...(args as never[])) ?? null,
    run: async () => {
      sqlite.query(sql).run(...(args as never[]));
      return { success: true, results: [] };
    },
    _sql: sql,
    _args: args,
  });

  const db = {
    prepare: (sql: string) => wrap(sql),
    batch: async (stmts: Array<{ _sql: string; _args: unknown[] }>) =>
      stmts.map((s) => {
        const isSelect = /^\s*SELECT/i.test(s._sql);
        if (isSelect) {
          return { results: sqlite.query(s._sql).all(...(s._args as never[])) };
        }
        sqlite.query(s._sql).run(...(s._args as never[]));
        return { results: [] };
      }),
  } as unknown as D1Database;

  return { db, sqlite };
}

describe("entry_embeds reverse index helpers", () => {
  test("syncs deduplicated embeds across locales, updates on edit, and cleans up on delete", async () => {
    const { db, sqlite } = createTestD1(true);
    sqlite.exec(`
      INSERT INTO entries (id, slug, type, status, published_at) VALUES
        (1, 'hello-world', 'post', 'published', '2026-12-20T00:00:00.000Z'),
        (2, 'draft-post', 'post', 'draft', NULL);
      INSERT INTO entry_translations (entry_id, locale, title, sort_order) VALUES
        (1, 'zh-CN', '你好世界', 0),
        (1, 'en', 'Hello World', 1),
        (2, 'zh-CN', '草稿', 0);
    `);

    await syncEntryEmbeds(db, 1, [
      "# Post\n\n[[download:cli]]\n\n[[poll:theme]]\n\n[[download:cli]]",
      "# EN\n\n[[download:cli]]\n\n```\n[[poll:ignored]]\n```",
    ]);
    await syncEntryEmbeds(db, 2, ["[[download:cli]]"]);

    const zhLinks = await findPublishedEntriesByEmbed(db, "download", ["cli", "missing"], {
      locale: "zh-CN",
      defaultLocale: "zh-CN",
      permalinkFormat: "/posts/:slug",
    });
    expect(zhLinks.get("cli")).toEqual([
      {
        entryId: 1,
        slug: "hello-world",
        title: "你好世界",
        path: "/posts/hello-world",
      },
    ]);
    expect(zhLinks.get("missing")).toBeUndefined();

    const enLinks = await findPublishedEntriesByEmbed(db, "download", ["cli"], {
      locale: "en",
      defaultLocale: "zh-CN",
      permalinkFormat: "/posts/:slug",
    });
    expect(enLinks.get("cli")?.[0]?.title).toBe("Hello World");
    expect(enLinks.get("cli")?.[0]?.path).toBe("/en/posts/hello-world");

    // Updating entry removes old embed cleanly
    await syncEntryEmbeds(db, 1, ["[[poll:theme]]"]);
    const afterEdit = await findPublishedEntriesByEmbed(db, "download", ["cli"]);
    expect(afterEdit.size).toBe(0);

    // Deleting entry removes all rows
    await deleteEntryEmbeds(db, 1);
    expect(sqlite.query("SELECT COUNT(*) AS c FROM entry_embeds WHERE entry_id = 1").get()).toEqual(
      { c: 0 },
    );
  });

  test("degrades gracefully when entry_embeds table is missing (pre-migration)", async () => {
    const { db } = createTestD1(false);
    await syncEntryEmbeds(db, 1, ["[[download:cli]]"]);
    await deleteEntryEmbeds(db, 1);
    const links = await findPublishedEntriesByEmbed(db, "download", ["cli"]);
    expect(links.size).toBe(0);
  });
});
