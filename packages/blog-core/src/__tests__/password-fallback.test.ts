import { describe, expect, test } from "bun:test";
import {
  isMissingPasswordColumnError,
  isMissingPasswordHintColumnError,
} from "../fast-reader/entry-rows.ts";
import { fetchEntryPageFast, fetchPublishedEntriesBatchFast } from "../index.ts";

function makePartialSchemaDb(missingColumn: "password_hint" | "password_hash") {
  const executedSql: string[] = [];
  const row = {
    id: 1,
    slug: "secret-post",
    type: "post",
    status: "published",
    pinned: 0,
    listed: 1,
    cover_image: null,
    password_hash: "$scrypt$secret-hash",
    password_hint: null,
    published_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    author_id: 1,
    username: "admin",
    display_name: "Admin",
    avatar_url: null,
    _translations_json: JSON.stringify([
      {
        entry_id: 1,
        locale: "en",
        title: "Secret Post",
        summary: "TOP SECRET SUMMARY",
        ai_summary: null,
        excerpt_text: "TOP SECRET BODY",
        rendered_html: "<p>TOP SECRET HTML</p>",
        toc_json: "[]",
        features_json: "{}",
        render_version: 1,
        render_mode: "compiled",
        plain_len: 15,
        plain_bytes: 15,
        sort_order: 0,
        id: 1,
      },
    ]),
  };

  const db = {
    prepare(sql: string) {
      return {
        sql,
        bind() {
          return this;
        },
        async all() {
          return { results: [] };
        },
        async first() {
          return null;
        },
        async run() {
          return { results: [] };
        },
      };
    },
    async batch(stmts: Array<{ sql: string }>) {
      for (const s of stmts) {
        executedSql.push(s.sql);
        if (s.sql.includes(`e.${missingColumn}`)) {
          throw new Error(`D1_ERROR: no such column: e.${missingColumn}`);
        }
      }
      return stmts.map((s) => {
        if (s.sql.includes("SELECT COUNT(*)")) return { results: [{ total: 1 }] };
        if (s.sql.includes("page_entries") || s.sql.includes("FROM entries e")) {
          const out = { ...row };
          if (!s.sql.includes("e.password_hash")) {
            (out as { password_hash?: string | null }).password_hash = undefined;
          }
          return { results: [out] };
        }
        return { results: [] };
      });
    },
  };

  return { db: db as unknown as D1Database, executedSql };
}

describe("password column fallback isolation", () => {
  test("predicates separate password_hash from password_hint", () => {
    expect(isMissingPasswordColumnError(new Error("no such column: e.password_hash"))).toBe(true);
    expect(isMissingPasswordColumnError(new Error("no such column: e.password_hint"))).toBe(false);
    expect(isMissingPasswordHintColumnError(new Error("no such column: e.password_hint"))).toBe(
      true,
    );
    expect(isMissingPasswordHintColumnError(new Error("no such column: e.password_hash"))).toBe(
      false,
    );
  });

  test("missing password_hint never disables password protection in list or detail fast readers", async () => {
    const listMock = makePartialSchemaDb("password_hint");
    const listRes = await fetchPublishedEntriesBatchFast(listMock.db, {
      type: "post",
      pagination: { limit: 10, offset: 0, locale: "en" },
    });
    const listItem = listRes.mapEntries("en").items[0];
    expect(listItem?.isProtected).toBe(true);
    expect(listItem?.summary).toBe("");
    expect(
      listMock.executedSql.some((s) => s.includes("e.password_hash, NULL AS password_hint")),
    ).toBe(true);

    const detailMock = makePartialSchemaDb("password_hint");
    const detailRes = await fetchEntryPageFast(detailMock.db, "secret-post", undefined, {
      type: "post",
      locale: "en",
    });
    const detail = detailRes.buildEntry("en")?.entry;
    expect(detail?.isProtected).toBe(true);
    expect(detail?.renderedHtml).toBe("");
    expect(
      detailMock.executedSql.some((s) => s.includes("e.password_hash, NULL AS password_hint")),
    ).toBe(true);
  });
});
