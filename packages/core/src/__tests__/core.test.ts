import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  BUILTIN_FEATURES,
  buildEdgeCacheKey,
  canManageEntry,
  fetchEntryPageFast,
  fetchFriendsPageFast,
  fetchMomentsPageFast,
  fetchPublishedEntriesBatchFast,
  fetchSiteContextFast,
  hasPermission,
  parseSiteSettingsRows,
  resolveModuleStates,
  SETTING_KEYS,
  searchEntriesFast,
} from "../index.ts";

function createCoreD1TestMock(
  sqlite: Database,
  onWithSession?: (arg?: string) => void,
): D1Database {
  const makeStmt = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      bind(...values: unknown[]) {
        args = values;
        return stmt;
      },
      async all<T = Record<string, unknown>>() {
        const results = sqlite.prepare(sql).all(...(args as [])) as T[];
        return { results, success: true, meta: {} };
      },
      async first<T = unknown>() {
        const rows = sqlite.prepare(sql).all(...(args as [])) as T[];
        return rows[0] ?? null;
      },
      async run() {
        const info = sqlite.prepare(sql).run(...(args as []));
        return { results: [], success: true, meta: { changes: info.changes } };
      },
    };
    return stmt;
  };
  const client = {
    prepare: makeStmt,
    async batch(stmts: Array<{ all: () => Promise<unknown> }>) {
      return Promise.all(stmts.map((s) => s.all()));
    },
    withSession(constraint?: string) {
      onWithSession?.(constraint);
      return {
        prepare: client.prepare,
        batch: client.batch,
        getBookmark: () => "mock",
      };
    },
  };
  return client as unknown as D1Database;
}

describe("@openrin/core", () => {
  test("RBAC matrix enforces 3-role permissions and ownership", () => {
    expect(hasPermission("admin", "site:manage")).toBe(true);
    expect(hasPermission("author", "site:manage")).toBe(false);
    expect(hasPermission("member", "entries:manage:own", { isOwner: true })).toBe(false);

    expect(canManageEntry({ id: 2, role: "author" }, 2)).toBe(true);
    expect(canManageEntry({ id: 2, role: "author" }, 99)).toBe(false);
    expect(canManageEntry({ id: 1, role: "admin" }, 99)).toBe(true);
  });

  test("FeatureRegistry resolves defaults and overrides", () => {
    expect(BUILTIN_FEATURES).toHaveLength(8);
    const defaults = resolveModuleStates();
    expect(defaults.comments).toBe(true);
    expect(defaults["ai-summary"]).toBe(false);

    const custom = resolveModuleStates({ comments: false, "ai-summary": true });
    expect(custom.comments).toBe(false);
    expect(custom["ai-summary"]).toBe(true);
  });

  test("edge cache key appends epoch safely", () => {
    const req = buildEdgeCacheKey("https://rin.example/en/post/hello?ref=rss", 7);
    expect(req.url).toBe("https://rin.example/en/post/hello?ref=rss&__rin_epoch=7");
  });

  test("fast-reader handles uninitialized DB gracefully and loads all public views in single D1 batch RTTs", async () => {
    const emptySqlite = new Database(":memory:");
    const emptyD1 = createCoreD1TestMock(emptySqlite);
    const uninitSite = await fetchSiteContextFast(emptyD1);
    expect(uninitSite.initialized).toBe(false);

    const sqlite = new Database(":memory:");
    for (const file of [
      "../../../db/migrations/0000_init.sql",
      "../../../db/migrations/0001_moment_translations.sql",
      "../../../db/migrations/0002_entry_translation_order.sql",
    ]) {
      sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
    }

    const insertSetting = sqlite.prepare(
      "INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)",
    );
    insertSetting.run(SETTING_KEYS.SITE_INITIALIZED, "true");
    insertSetting.run(SETTING_KEYS.SITE_NAME, JSON.stringify("Fast Rin"));
    insertSetting.run(SETTING_KEYS.THEME_ACTIVE, JSON.stringify("shiue"));
    insertSetting.run(
      SETTING_KEYS.I18N_CONFIG,
      JSON.stringify({
        defaultLocale: "zh-CN",
        enabledLocales: ["zh-CN", "en"],
        showUntranslatedInList: false,
      }),
    );

    const author = sqlite
      .prepare(
        "INSERT INTO users (username, display_name, role, status) VALUES ('bob', 'Bob', 'admin', 'active') RETURNING id",
      )
      .get() as { id: number };
    const tagRow = sqlite
      .prepare("INSERT INTO tags (slug, name) VALUES ('workers', 'Workers') RETURNING id")
      .get() as { id: number };
    const entry = sqlite
      .prepare(
        "INSERT INTO entries (slug, type, status, pinned, listed, author_id, published_at) VALUES ('fast-ssr', 'post', 'published', 1, 1, ?, '2026-12-15T00:00:00Z') RETURNING id",
      )
      .get(author.id) as { id: number };
    sqlite
      .prepare("INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)")
      .run(entry.id, tagRow.id);
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text) VALUES (?, 'zh-CN', '极速 SSR', '单次 RTT', '# 极速', '<h1>极速</h1>', '极速 SSR')",
      )
      .run(entry.id);
    sqlite
      .prepare(
        "INSERT INTO entries_fts (entry_id, locale, title, summary, plain_text) VALUES (?, 'zh-CN', '极速 SSR', '单次 RTT', '极速 SSR')",
      )
      .run(entry.id);
    sqlite
      .prepare("INSERT INTO entry_stats (entry_id, pv, hll_data) VALUES (?, 42, '')")
      .run(entry.id);
    sqlite
      .prepare(
        "INSERT INTO comments (entry_id, guest_name, content, status) VALUES (?, 'Guest1', 'Approved!', 'approved'), (?, 'Guest2', 'Hidden', 'pending')",
      )
      .run(entry.id, entry.id);
    sqlite
      .prepare(
        "INSERT INTO friends (name, description, avatar_url, site_url, status, sort_order) VALUES ('Rin Friend', 'Desc', 'https://rin.example/a.png', 'https://friend.example', 'approved', 1), ('Pending Friend', '', 'https://rin.example/b.png', 'https://pending.example', 'pending', 2)",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO moments (author_id, content_md, rendered_html, media_json, translations_json) VALUES (?, '中文动态', '<p>中文动态</p>', '[]', ?)",
      )
      .run(
        author.id,
        JSON.stringify({ en: { contentMd: "English note", renderedHtml: "<p>English note</p>" } }),
      );

    const parsed = parseSiteSettingsRows([
      { key: SETTING_KEYS.SITE_INITIALIZED, valueJson: "true" },
      { key: SETTING_KEYS.THEME_ACTIVE, valueJson: JSON.stringify("classic") },
    ]);
    expect(parsed.initialized).toBe(true);
    expect(parsed.activeThemeId).toBe("classic");
    expect(parsed.i18n.showUntranslatedInList).toBe(true);

    const parsedWithoutFlag = parseSiteSettingsRows([
      {
        key: SETTING_KEYS.I18N_CONFIG,
        valueJson: JSON.stringify({ defaultLocale: "zh-CN", enabledLocales: ["zh-CN", "en"] }),
      },
    ]);
    expect(parsedWithoutFlag.i18n.showUntranslatedInList).toBe(true);

    const sessionArgs: Array<string | undefined> = [];
    const d1 = createCoreD1TestMock(sqlite, (arg) => sessionArgs.push(arg));

    const friendsRes = await fetchFriendsPageFast(d1);
    expect(friendsRes.site.activeThemeId).toBe("shiue");
    expect(friendsRes.friends).toHaveLength(1);
    expect(friendsRes.friends[0]?.name).toBe("Rin Friend");

    const momentsRes = await fetchMomentsPageFast(d1, { preloadedSite: friendsRes.site });
    expect(momentsRes.localizeMoments("en").items[0]?.contentMd).toBe("English note");
    expect(momentsRes.localizeMoments("zh-CN").total).toBe(1);

    const listBatch = await fetchPublishedEntriesBatchFast(d1, { tagSlug: "workers" });
    expect(listBatch.tag?.name).toBe("Workers");
    expect(listBatch.mapEntries("zh-CN").items[0]?.pinned).toBe(true);
    expect(listBatch.mapEntries("en").total).toBe(0);
    expect(listBatch.buildTagCounts("zh-CN")[0]?.count).toBe(1);

    const fallbackListBatch = await fetchPublishedEntriesBatchFast(d1, {
      tagSlug: "workers",
      preloadedSite: parsed,
    });
    const fallbackEntries = fallbackListBatch.mapEntries("en");
    expect(fallbackEntries.total).toBe(1);
    expect(fallbackEntries.items[0]?.locale).toBe("zh-CN");
    expect(fallbackEntries.items[0]?.requestedLocale).toBe("en");
    expect(fallbackEntries.items[0]?.isFallbackLocale).toBe(true);
    expect(fallbackListBatch.buildTagCounts("en")[0]?.count).toBe(1);

    const entryBatch = await fetchEntryPageFast(d1, "fast-ssr", friendsRes.site);
    const builtFallback = entryBatch.buildEntry("en");
    expect(builtFallback).not.toBeNull();
    expect(builtFallback?.entry.isFallbackLocale).toBe(true);
    expect(builtFallback?.stats.pv).toBe(42);
    expect(builtFallback?.comments).toHaveLength(1);
    expect(builtFallback?.comments[0]?.content).toBe("Approved!");

    const hits = await searchEntriesFast(d1, "极速", "zh-CN");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.slug).toBe("fast-ssr");

    expect(sessionArgs.every((arg) => arg === "first-unconstrained")).toBe(true);
  });
});
