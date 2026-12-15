import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import * as schema from "../schema.ts";

describe("@rin/db schema and 0000_init.sql", () => {
  test("initial migration executes cleanly and supports Drizzle + FTS5 queries", () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const initSql = readFileSync(
      resolve(import.meta.dir, "../../migrations/0000_init.sql"),
      "utf8",
    );
    const momentsSql = readFileSync(
      resolve(import.meta.dir, "../../migrations/0001_moment_translations.sql"),
      "utf8",
    );
    sqlite.exec(initSql);
    sqlite.exec(momentsSql);
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, "../../migrations/0002_entry_translation_order.sql"),
        "utf8",
      ),
    );

    const db = drizzle(sqlite, { schema });

    const [user] = db
      .insert(schema.users)
      .values({
        username: "admin",
        displayName: "Admin",
        role: "admin",
        status: "active",
      })
      .returning()
      .all();

    expect(user?.id).toBe(1);

    const [entry] = db
      .insert(schema.entries)
      .values({
        slug: "hello-rin",
        type: "post",
        status: "published",
        authorId: user!.id,
      })
      .returning()
      .all();

    expect(entry?.slug).toBe("hello-rin");

    db.insert(schema.entryTranslations)
      .values({
        entryId: entry!.id,
        locale: "en",
        title: "Hello Rin",
        summary: "Edge native blog",
        contentMd: "# Hello",
        renderedHtml: "<h1>Hello</h1>",
        plainText: "Hello Edge native blog",
      })
      .run();

    sqlite
      .prepare(
        "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, ?, ?, ?, ?)",
      )
      .run(entry!.id, "en", "Hello Rin", "Edge native blog", "Hello Edge native blog");

    const hits = sqlite
      .prepare("SELECT entry_id, locale, title FROM entries_fts WHERE entries_fts MATCH ?")
      .all("Edge") as Array<{ entry_id: number; locale: string; title: string }>;

    expect(hits).toHaveLength(1);
    expect(hits[0]?.entry_id).toBe(entry!.id);
    expect(hits[0]?.locale).toBe("en");
  });
});
