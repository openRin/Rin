import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  fetchEntryPageFast,
  fetchPublishedEntriesBatchFast,
  PUBLIC_ENTRY_LISTED_SQL,
} from "@openrin/blog-core/fast-reader";
import { CATEGORIES_MIGRATIONS } from "../../plugins/categories/src/migrations.ts";
import { categoriesEntriesContributor } from "../../plugins/categories/src/server/contributors.ts";
import { REVISIONS_MIGRATIONS } from "../../plugins/revisions/src/migrations/index.ts";
import { SEARCH_MIGRATIONS } from "../../plugins/search/src/migrations.ts";
import { tagsEntriesContributor } from "../../plugins/tags/src/server/contributors.ts";
import { createSqliteD1Mock } from "./d1-mock.ts";

const MIGRATIONS_DIR = resolve(import.meta.dir, "../../migrations");

const ROOT_MIGRATIONS = [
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
  "0013_entries_discovery_perf_indexes.sql",
];

function createFullSchemaDb() {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const name of ROOT_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(MIGRATIONS_DIR, name), "utf8"));
  }
  for (const mig of CATEGORIES_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  for (const mig of REVISIONS_MIGRATIONS) {
    sqlite.exec(mig.sql);
  }
  for (const mig of SEARCH_MIGRATIONS) {
    if (mig.name === "0001_init_search.sql") continue; // already created in 0000_init.sql
    sqlite.exec(mig.sql);
  }

  sqlite.exec(`
    INSERT INTO users (id, username, display_name, role, status)
    VALUES (1, 'admin', 'Admin', 'admin', 'active');
    INSERT INTO categories (id, slug, name, description, parent_id, sort_order)
    VALUES (1, 'eng', 'Engineering', '', NULL, 0),
           (2, 'db', 'Databases', '', 1, 1);
    INSERT INTO tags (id, slug, name) VALUES (1, 'sqlite', 'SQLite'), (2, 'edge', 'Edge');
    INSERT INTO entries (id, slug, type, status, author_id, pinned, pinned_at, listed, category_id, published_at, created_at, updated_at)
    VALUES
      (1, 'pinned-post', 'post', 'published', 1, 1, '2026-12-01T00:00:00.000Z', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
      (2, 'recent-post', 'post', 'published', 1, 0, NULL, 1, 2, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
      (3, 'draft-post', 'post', 'draft', 1, 0, NULL, 1, 1, NULL, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
      (4, 'unlisted-post', 'post', 'published', 1, 0, NULL, 0, 1, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'),
      (5, 'future-post', 'post', 'published', 1, 0, NULL, 1, 1, '2099-01-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z');
    INSERT INTO entry_translations (id, entry_id, locale, title, summary, content_md, rendered_html, plain_text, sort_order)
    VALUES
      (10, 1, 'zh-CN', '置顶文章', '摘要', '内容', '<p>内容</p>', '置顶正文', 0),
      (11, 1, 'en', 'Pinned Post', 'Summary', 'Body', '<p>Body</p>', 'Pinned body', 1),
      (20, 2, 'zh-CN', '最新文章', '摘要', '内容', '<p>内容</p>', '最新正文', 0),
      (30, 3, 'zh-CN', '草稿文章', '', '', '', '草稿正文', 0);
    INSERT INTO entry_tags (entry_id, tag_id) VALUES (1, 1), (2, 1), (2, 2);
    INSERT INTO entry_revisions (entry_id, locale, title, summary, content_md, author_id, reason, created_at)
    VALUES (1, 'zh-CN', 'v1', '', 'old', 1, 'save', '2026-01-01T00:00:00.000Z'),
           (1, 'en', 'v1-en', '', 'old', 1, 'save', '2026-01-02T00:00:00.000Z');
    INSERT INTO site_settings (key, value_json, is_public) VALUES
      ('i18n.config', '{"defaultLocale":"zh-CN","enabledLocales":["zh-CN","en"],"showUntranslatedInList":false}', 1);
  `);
  // Re-run FTS5 alignment after seed data
  sqlite.exec(SEARCH_MIGRATIONS.find((m) => m.name === "0002_fts_rowid_align.sql")!.sql);

  return sqlite;
}

function explain(sqlite: Database, sql: string, ...args: (string | number | null)[]): string[] {
  const rows = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{
    detail: string;
  }>;
  return rows.map((r) => r.detail);
}

describe("SQL query plans & indexes (entries / discovery / FTS5)", () => {
  test("drops stale indexes and creates new partial/covering indexes and view", () => {
    const sqlite = createFullSchemaDb();
    const indexNames = (
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IS NOT NULL")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    expect(indexNames).not.toContain("entry_translations_render_state_idx");
    expect(indexNames).not.toContain("entry_translations_locale_idx");
    expect(indexNames).not.toContain("entries_feed_idx");
    expect(indexNames).not.toContain("entries_feed_pinned_at_idx");
    expect(indexNames).not.toContain("entries_category_idx");

    expect(indexNames).toContain("entries_public_feed_idx");
    expect(indexNames).toContain("entries_admin_order_idx");
    expect(indexNames).toContain("entries_admin_type_status_order_idx");
    expect(indexNames).toContain("entry_translations_entry_order_idx");
    expect(indexNames).toContain("entries_category_public_feed_idx");
    expect(indexNames).toContain("entries_category_lookup_idx");
    expect(indexNames).toContain("idx_entry_revisions_entry_created");

    const views = (
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'view'").all() as Array<{
        name: string;
      }>
    ).map((r) => r.name);
    expect(views).toContain("v_public_listed_entries");
  });

  test("migration 0013 normalizes pinned_at invariant", () => {
    const sqlite = new Database(":memory:");
    for (const name of ROOT_MIGRATIONS.slice(0, -1)) {
      sqlite.exec(readFileSync(resolve(MIGRATIONS_DIR, name), "utf8"));
    }
    sqlite.exec(`
      INSERT INTO users (id, username, display_name, role, status)
      VALUES (1, 'admin', 'Admin', 'admin', 'active');
      INSERT INTO entries (id, slug, type, status, author_id, pinned, pinned_at, listed, published_at, created_at, updated_at)
      VALUES
        (1, 'p1', 'post', 'published', 1, 1, NULL, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
        (2, 'p2', 'post', 'published', 1, 0, '2026-03-01T00:00:00.000Z', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z');
    `);
    sqlite.exec(
      readFileSync(resolve(MIGRATIONS_DIR, "0013_entries_discovery_perf_indexes.sql"), "utf8"),
    );
    const rows = sqlite
      .prepare("SELECT id, pinned, pinned_at FROM entries ORDER BY id ASC")
      .all() as Array<{ id: number; pinned: number; pinned_at: string | null }>;
    expect(rows).toEqual([
      { id: 1, pinned: 1, pinned_at: "2026-02-01T00:00:00.000Z" },
      { id: 2, pinned: 0, pinned_at: null },
    ]);
  });

  test("Home/Archive feed uses entries_public_feed_idx with zero temp B-trees", () => {
    const sqlite = createFullSchemaDb();
    const plan = explain(
      sqlite,
      `SELECT e.id, e.slug FROM entries e WHERE e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL} ORDER BY e.pinned DESC, e.pinned_at DESC, e.published_at DESC, e.id DESC LIMIT 10 OFFSET 0`,
      "post",
    );
    expect(plan.some((p) => p.includes("entries_public_feed_idx"))).toBe(true);
    expect(plan.some((p) => p.includes("USE TEMP B-TREE"))).toBe(false);
  });

  test("Tag detail uses IN subquery and avoids temp B-tree sort", () => {
    const sqlite = createFullSchemaDb();
    const plan = explain(
      sqlite,
      `SELECT e.id FROM entries e WHERE e.type = ? AND ${PUBLIC_ENTRY_LISTED_SQL} AND e.id IN (SELECT et.entry_id FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id WHERE tg.slug = ?) ORDER BY e.pinned DESC, e.pinned_at DESC, e.published_at DESC, e.id DESC LIMIT 10`,
      "post",
      "sqlite",
    );
    expect(plan.some((p) => p.includes("entries_public_feed_idx"))).toBe(true);
    expect(plan.some((p) => p.includes("USE TEMP B-TREE FOR ORDER BY"))).toBe(false);
  });

  test("Category detail (single id) and category counts use covering/partial indexes with zero temp B-trees", () => {
    const sqlite = createFullSchemaDb();
    const detailPlan = explain(
      sqlite,
      `SELECT e.id FROM entries e WHERE e.type = ? AND e.category_id = ? AND ${PUBLIC_ENTRY_LISTED_SQL} ORDER BY e.pinned DESC, e.pinned_at DESC, e.published_at DESC, e.id DESC LIMIT 10`,
      "post",
      1,
    );
    expect(detailPlan.some((p) => p.includes("entries_category_public_feed_idx"))).toBe(true);
    expect(detailPlan.some((p) => p.includes("USE TEMP B-TREE"))).toBe(false);

    const publicCountPlan = explain(
      sqlite,
      `SELECT e.category_id, COUNT(e.id) AS count FROM entries e WHERE e.category_id IS NOT NULL AND e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} GROUP BY e.category_id`,
    );
    expect(publicCountPlan.some((p) => p.includes("entries_category_public_feed_idx"))).toBe(true);
    expect(publicCountPlan.some((p) => p.includes("USE TEMP B-TREE"))).toBe(false);

    const deleteLookupPlan = explain(
      sqlite,
      "UPDATE entries SET category_id = NULL WHERE category_id = ?",
      1,
    );
    expect(deleteLookupPlan.some((p) => p.includes("entries_category_lookup_idx"))).toBe(true);
  });

  test("Admin list (unfiltered and type+status) uses admin order indexes with zero temp B-trees", () => {
    const sqlite = createFullSchemaDb();
    const allPlan = explain(
      sqlite,
      "SELECT e.id FROM entries e ORDER BY e.pinned DESC, e.pinned_at DESC, e.updated_at DESC, e.id DESC LIMIT 20 OFFSET 0",
    );
    expect(allPlan.some((p) => p.includes("entries_admin_order_idx"))).toBe(true);
    expect(allPlan.some((p) => p.includes("USE TEMP B-TREE"))).toBe(false);

    const filteredPlan = explain(
      sqlite,
      "SELECT e.id FROM entries e WHERE e.type = ? AND e.status = ? ORDER BY e.pinned DESC, e.pinned_at DESC, e.updated_at DESC, e.id DESC LIMIT 20 OFFSET 0",
      "post",
      "published",
    );
    expect(filteredPlan.some((p) => p.includes("entries_admin_type_status_order_idx"))).toBe(true);
    expect(filteredPlan.some((p) => p.includes("USE TEMP B-TREE"))).toBe(false);
  });

  test("Revisions unfiltered uses idx_entry_revisions_entry_created with zero temp B-trees", () => {
    const sqlite = createFullSchemaDb();
    const plan = explain(
      sqlite,
      "SELECT r.id FROM entry_revisions r LEFT JOIN users u ON r.author_id = u.id WHERE r.entry_id = ? ORDER BY r.created_at DESC, r.id DESC LIMIT 100",
      1,
    );
    expect(plan.some((p) => p.includes("idx_entry_revisions_entry_created"))).toBe(true);
    expect(plan.some((p) => p.includes("USE TEMP B-TREE"))).toBe(false);
  });

  test("Sitemap uses covering entry_translations_entry_order_idx and entries_public_feed_idx", () => {
    const sqlite = createFullSchemaDb();
    const plan = explain(
      sqlite,
      `SELECT e.id, e.slug, (SELECT GROUP_CONCAT(t.locale) FROM (SELECT locale FROM entry_translations WHERE entry_id = e.id ORDER BY sort_order ASC, id ASC) t) AS locales_csv FROM entries e WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} ORDER BY e.pinned DESC, e.pinned_at DESC, e.published_at DESC, e.id DESC LIMIT 500`,
    );
    expect(plan.some((p) => p.includes("entries_public_feed_idx"))).toBe(true);
    expect(plan.some((p) => p.includes("COVERING INDEX entry_translations_entry_order_idx"))).toBe(
      true,
    );
    expect(plan.some((p) => p.includes("USE TEMP B-TREE"))).toBe(false);
  });

  test("entries_fts aligns rowid = entry_translations.id and uses VIRTUAL TABLE INDEX 0:=", () => {
    const sqlite = createFullSchemaDb();
    const ftsRows = sqlite
      .prepare("SELECT rowid, entry_id, locale FROM entries_fts ORDER BY rowid ASC")
      .all() as Array<{ rowid: number; entry_id: number; locale: string }>;
    // Only published entries (draft entry 3 excluded)
    expect(ftsRows).toEqual([
      { rowid: 10, entry_id: 1, locale: "zh-CN" },
      { rowid: 11, entry_id: 1, locale: "en" },
      { rowid: 20, entry_id: 2, locale: "zh-CN" },
    ]);

    const seekPlan = explain(
      sqlite,
      "UPDATE entries_fts SET plain_text = ? WHERE rowid = ?",
      "x",
      10,
    );
    expect(seekPlan.some((p) => p.includes("VIRTUAL TABLE INDEX 0:="))).toBe(true);
  });

  test("v_public_listed_entries returns only published, listed, non-future entries", () => {
    const sqlite = createFullSchemaDb();
    const rows = sqlite
      .prepare("SELECT slug FROM v_public_listed_entries ORDER BY id ASC")
      .all() as Array<{ slug: string }>;
    expect(rows.map((r) => r.slug)).toEqual(["pinned-post", "recent-post"]);
  });

  test("fetchPublishedEntriesBatchFast executes in 1 RTT with WITH cfg CTE and respects strict locale", async () => {
    const sqlite = createFullSchemaDb();
    let batchCalls = 0;
    const rawD1 = createSqliteD1Mock(sqlite);
    const spyD1 = {
      ...rawD1,
      withSession() {
        const s = rawD1.withSession();
        return {
          ...s,
          async batch(stmts: D1PreparedStatement[]) {
            batchCalls += 1;
            return s.batch(stmts);
          },
        };
      },
    } as unknown as D1Database;

    // Request 'en' when showUntranslatedInList=false and defaultLocale='zh-CN'
    const res = await fetchPublishedEntriesBatchFast(spyD1, {
      type: "post",
      contributors: [tagsEntriesContributor, categoriesEntriesContributor],
      pagination: { limit: 10, offset: 0, locale: "en" },
    });
    expect(batchCalls).toBe(1);
    const mapped = res.mapEntries("en");
    expect(mapped.total).toBe(1);
    expect(mapped.items.map((i) => i.slug)).toEqual(["pinned-post"]);
  });

  test("fetchEntryPageFast gates rendered_html to active/default locale when locale hint provided", async () => {
    const sqlite = createFullSchemaDb();
    sqlite.exec(
      "UPDATE entry_translations SET rendered_html = '<p>ZH_ONLY</p>' WHERE id = 10; UPDATE entry_translations SET rendered_html = '<p>EN_ONLY</p>' WHERE id = 11;",
    );
    const d1 = createSqliteD1Mock(sqlite);
    const batch = await fetchEntryPageFast(d1, "pinned-post", undefined, {
      type: "post",
      locale: "en",
      includeContentMd: false,
    });
    const built = batch.buildEntry("en");
    expect(built?.entry.renderedHtml).toBe("<p>EN_ONLY</p>");
    expect(built?.entry.availableLocales).toEqual(["zh-CN", "en"]);
  });
});
