import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RinDatabase } from "@rin/db";
import * as schema from "@rin/db/schema";
import { drizzle } from "drizzle-orm/bun-sqlite";
import {
  BUILTIN_FEATURES,
  buildEdgeCacheKey,
  canManageEntry,
  DirectDataProvider,
  fetchEntryPageFast,
  fetchFriendsPageFast,
  fetchMomentsPageFast,
  fetchPublishedEntriesBatchFast,
  fetchSiteContextFast,
  hasPermission,
  parseSiteSettingsRows,
  resolveModuleStates,
  SETTING_KEYS,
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

describe("@rin/core", () => {
  test("RBAC matrix enforces 3-role permissions and ownership", () => {
    expect(hasPermission("admin", "site:manage")).toBe(true);
    expect(hasPermission("author", "site:manage")).toBe(false);
    expect(hasPermission("member", "entries:manage:own", { isOwner: true })).toBe(false);

    expect(canManageEntry({ id: 2, role: "author" }, 2)).toBe(true);
    expect(canManageEntry({ id: 2, role: "author" }, 99)).toBe(false);
    expect(canManageEntry({ id: 1, role: "admin" }, 99)).toBe(true);
  });

  test("FeatureRegistry resolves defaults and overrides", () => {
    expect(BUILTIN_FEATURES).toHaveLength(7);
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

  test("DirectDataProvider handles uninitialized DB gracefully and supports multi-locale fallback", async () => {
    const sqlite = new Database(":memory:");
    const emptyDb = drizzle(sqlite, { schema });
    const uninitProvider = new DirectDataProvider(emptyDb as unknown as RinDatabase);
    const siteBeforeMigration = await uninitProvider.getSiteContext();
    expect(siteBeforeMigration.initialized).toBe(false);

    const initSql = readFileSync(
      resolve(import.meta.dir, "../../../db/migrations/0000_init.sql"),
      "utf8",
    );
    const momentsSql = readFileSync(
      resolve(import.meta.dir, "../../../db/migrations/0001_moment_translations.sql"),
      "utf8",
    );
    sqlite.exec(initSql);
    sqlite.exec(momentsSql);
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, "../../../db/migrations/0002_entry_translation_order.sql"),
        "utf8",
      ),
    );

    emptyDb
      .insert(schema.siteSettings)
      .values([
        { key: SETTING_KEYS.SITE_INITIALIZED, valueJson: "true", isPublic: true },
        { key: SETTING_KEYS.SITE_NAME, valueJson: JSON.stringify("My Rin"), isPublic: true },
        {
          key: SETTING_KEYS.I18N_CONFIG,
          valueJson: JSON.stringify({
            defaultLocale: "zh-CN",
            enabledLocales: ["zh-CN", "en"],
            showUntranslatedInList: false,
          }),
          isPublic: true,
        },
      ])
      .run();

    const [author] = emptyDb
      .insert(schema.users)
      .values({ username: "alice", displayName: "Alice", role: "admin", status: "active" })
      .returning()
      .all();

    const [entry] = emptyDb
      .insert(schema.entries)
      .values({
        slug: "first-post",
        type: "post",
        status: "published",
        authorId: author!.id,
        publishedAt: "2026-12-15T00:00:00Z",
      })
      .returning()
      .all();

    emptyDb
      .insert(schema.entryTranslations)
      .values({
        entryId: entry!.id,
        locale: "zh-CN",
        title: "第一篇文章",
        summary: "你好世界",
        contentMd: "# 你好",
        renderedHtml: "<h1>你好</h1>",
        plainText: "你好",
      })
      .run();

    const zhList = await uninitProvider.listPublishedEntries({ locale: "zh-CN" });
    expect(zhList.total).toBe(1);
    expect(zhList.items[0]?.title).toBe("第一篇文章");

    const enListHidden = await uninitProvider.listPublishedEntries({ locale: "en" });
    expect(enListHidden.total).toBe(0);

    const directFallback = await uninitProvider.getEntryBySlug("first-post", "en");
    expect(directFallback).not.toBeNull();
    expect(directFallback?.isFallbackLocale).toBe(true);
    expect(directFallback?.locale).toBe("zh-CN");

    const parsed = parseSiteSettingsRows([
      { key: SETTING_KEYS.SITE_INITIALIZED, valueJson: "true" },
      { key: SETTING_KEYS.THEME_ACTIVE, valueJson: JSON.stringify("classic") },
    ]);
    expect(parsed.initialized).toBe(true);
    expect(parsed.activeThemeId).toBe("classic");
  });

  test("fast-reader loads all public views in single D1 batch RTTs via withSession('first-unconstrained')", async () => {
    const emptySqlite = new Database(":memory:");
    const emptyD1 = createCoreD1TestMock(emptySqlite);
    const uninitSite = await fetchSiteContextFast(emptyD1);
    expect(uninitSite.initialized).toBe(false);

    const sqlite = new Database(":memory:");
    sqlite.exec(
      readFileSync(resolve(import.meta.dir, "../../../db/migrations/0000_init.sql"), "utf8"),
    );
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, "../../../db/migrations/0001_moment_translations.sql"),
        "utf8",
      ),
    );
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, "../../../db/migrations/0002_entry_translation_order.sql"),
        "utf8",
      ),
    );

    const db = drizzle(sqlite, { schema });
    db.insert(schema.siteSettings)
      .values([
        { key: SETTING_KEYS.SITE_INITIALIZED, valueJson: "true", isPublic: true },
        { key: SETTING_KEYS.SITE_NAME, valueJson: JSON.stringify("Fast Rin"), isPublic: true },
        { key: SETTING_KEYS.THEME_ACTIVE, valueJson: JSON.stringify("shiue"), isPublic: true },
        {
          key: SETTING_KEYS.I18N_CONFIG,
          valueJson: JSON.stringify({
            defaultLocale: "zh-CN",
            enabledLocales: ["zh-CN", "en"],
            showUntranslatedInList: false,
          }),
          isPublic: true,
        },
      ])
      .run();

    const [author] = db
      .insert(schema.users)
      .values({ username: "bob", displayName: "Bob", role: "admin", status: "active" })
      .returning()
      .all();
    const [tagRow] = db
      .insert(schema.tags)
      .values({ slug: "workers", name: "Workers" })
      .returning()
      .all();
    const [entry] = db
      .insert(schema.entries)
      .values({
        slug: "fast-ssr",
        type: "post",
        status: "published",
        pinned: true,
        listed: true,
        authorId: author!.id,
        publishedAt: "2026-12-15T00:00:00Z",
      })
      .returning()
      .all();
    db.insert(schema.entryTags).values({ entryId: entry!.id, tagId: tagRow!.id }).run();
    db.insert(schema.entryTranslations)
      .values([
        {
          entryId: entry!.id,
          locale: "zh-CN",
          title: "极速 SSR",
          summary: "单次 RTT",
          contentMd: "# 极速",
          renderedHtml: "<h1>极速</h1>",
          plainText: "极速 SSR",
        },
      ])
      .run();
    db.insert(schema.entryStats).values({ entryId: entry!.id, pv: 42, hllData: "" }).run();
    db.insert(schema.comments)
      .values([
        { entryId: entry!.id, guestName: "Guest1", content: "Approved!", status: "approved" },
        { entryId: entry!.id, guestName: "Guest2", content: "Hidden", status: "pending" },
      ])
      .run();
    db.insert(schema.friends)
      .values([
        {
          name: "Rin Friend",
          description: "Desc",
          avatarUrl: "https://rin.example/a.png",
          siteUrl: "https://friend.example",
          status: "approved",
          sortOrder: 1,
        },
        {
          name: "Pending Friend",
          description: "",
          avatarUrl: "https://rin.example/b.png",
          siteUrl: "https://pending.example",
          status: "pending",
          sortOrder: 2,
        },
      ])
      .run();
    db.insert(schema.moments)
      .values({
        authorId: author!.id,
        contentMd: "中文动态",
        renderedHtml: "<p>中文动态</p>",
        mediaJson: "[]",
        translationsJson: JSON.stringify({
          en: { contentMd: "English note", renderedHtml: "<p>English note</p>" },
        }),
      })
      .run();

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

    const entryBatch = await fetchEntryPageFast(d1, "fast-ssr", friendsRes.site);
    const builtFallback = entryBatch.buildEntry("en");
    expect(builtFallback).not.toBeNull();
    expect(builtFallback?.entry.isFallbackLocale).toBe(true);
    expect(builtFallback?.stats.pv).toBe(42);
    expect(builtFallback?.comments).toHaveLength(1);
    expect(builtFallback?.comments[0]?.content).toBe("Approved!");
    expect(sessionArgs.every((arg) => arg === "first-unconstrained")).toBe(true);
  });
});
