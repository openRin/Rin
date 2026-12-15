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
  hasPermission,
  parseSiteSettingsRows,
  resolveModuleStates,
  SETTING_KEYS,
} from "../index.ts";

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
});
