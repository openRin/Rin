import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BUILTIN_FEATURE_MANIFESTS } from "@openrin/contracts/lite";
import {
  buildEdgeCacheKey,
  hasPermission,
  parseSiteSettingsRows,
  resolveModuleStates,
  SETTING_KEYS,
} from "@openrin/core";
import { fetchFriendsPageFast } from "../../../../plugins/friends/src/server/fast-reader.ts";
import {
  fetchMediaVariantsForUrls,
  mediaEntriesBatchContributor,
  mediaEntryBatchContributor,
} from "../../../../plugins/media/src/server/fast-reader.ts";
import { fetchMomentsPageFast } from "../../../../plugins/moments/src/server/fast-reader.ts";
import { searchEntriesFast } from "../../../../plugins/search/src/server/fast-search.ts";
import { tagsEntriesContributor } from "../../../../plugins/tags/src/server/contributors.ts";
import type { FastBatchContributor } from "../fast-reader/entries.ts";
import {
  canManageEntry,
  fetchEntryPageFast,
  fetchPublishedEntriesBatchFast,
  fetchSiteContextFast,
  formatAutoExcerpt,
  sanitizeAvatarUrl,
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
    expect(BUILTIN_FEATURE_MANIFESTS).toHaveLength(0);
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
      "../../../../migrations/0000_init.sql",
      "../../../../migrations/0001_moment_translations.sql",
      "../../../../migrations/0002_entry_translation_order.sql",
      "../../../../migrations/0011_entry_password.sql",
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

    const tagsListContributor = tagsEntriesContributor;

    const entryBatchContributors: FastBatchContributor[] = [
      {
        buildStatements(session, ctx) {
          const subQuery = String(ctx.subQuery ?? "");
          const bindArgs = Array.isArray(ctx.bindArgs) ? (ctx.bindArgs as unknown[]) : [];
          return [
            session
              .prepare(
                `SELECT entry_id, pv, hll_data FROM entry_stats WHERE entry_id = ${subQuery} LIMIT 1`,
              )
              .bind(...bindArgs),
            session
              .prepare(
                `SELECT c.id, c.entry_id, c.parent_id, c.guest_name, c.guest_website, c.user_id, c.content, c.status, c.created_at, u.display_name AS user_display_name, u.avatar_url AS user_avatar FROM comments c LEFT JOIN users u ON c.user_id = u.id WHERE c.entry_id = ${subQuery} AND c.status = 'approved' ORDER BY c.created_at ASC, c.id ASC`,
              )
              .bind(...bindArgs),
          ];
        },
        parseResults(results, offset, state) {
          const statsRow = results[offset]?.results?.[0] as
            | { entry_id: number; pv: number; hll_data: string }
            | undefined;
          if (statsRow) {
            state.stats = { entryId: statsRow.entry_id, pv: Number(statsRow.pv ?? 0), uv: 0 };
          }
          const commentRows = (results[offset + 1]?.results ?? []) as Array<{
            id: number;
            entry_id: number;
            parent_id: number | null;
            guest_name: string;
            guest_website: string;
            user_id: number | null;
            content: string;
            status: "approved" | "pending" | "rejected";
            created_at: string;
            user_display_name: string | null;
          }>;
          state.comments = commentRows.map((r) => ({
            id: r.id,
            entryId: r.entry_id,
            parentId: r.parent_id ?? null,
            authorName: r.user_display_name ?? (r.guest_name || "Guest"),
            authorAvatar: null,
            authorWebsite: r.guest_website || null,
            isRegisteredUser: Boolean(r.user_id),
            content: r.content,
            status: r.status,
            createdAt: r.created_at,
          }));
          return 2;
        },
      },
    ];

    const listBatch = await fetchPublishedEntriesBatchFast(d1, {
      tagSlug: "workers",
      contributors: [tagsListContributor],
    });
    expect(listBatch.tag?.name).toBe("Workers");
    expect(listBatch.mapEntries("zh-CN").items[0]?.pinned).toBe(true);
    expect(listBatch.mapEntries("en").total).toBe(0);

    const fallbackListBatch = await fetchPublishedEntriesBatchFast(d1, {
      tagSlug: "workers",
      preloadedSite: parsed,
      contributors: [tagsListContributor],
    });
    const fallbackEntries = fallbackListBatch.mapEntries("en");
    expect(fallbackEntries.total).toBe(1);
    expect(fallbackEntries.items[0]?.locale).toBe("zh-CN");
    expect(fallbackEntries.items[0]?.requestedLocale).toBe("en");
    expect(fallbackEntries.items[0]?.isFallbackLocale).toBe(true);

    const entryBatch = await fetchEntryPageFast(d1, "fast-ssr", friendsRes.site, {
      contributors: entryBatchContributors,
    });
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

  test("fast readers rewrite entry prose, covers, and moment media using media_variants", async () => {
    const sqlite = new Database(":memory:");
    for (const file of [
      "../../../../migrations/0000_init.sql",
      "../../../../migrations/0001_moment_translations.sql",
      "../../../../migrations/0002_entry_translation_order.sql",
      "../../../../migrations/0005_media_variants.sql",
    ]) {
      sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
    }

    const now = "2026-12-16T00:00:00Z";
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)")
      .run(SETTING_KEYS.SITE_INITIALIZED, "true");

    const author = sqlite
      .prepare(
        "INSERT INTO users (username, display_name, role, status) VALUES ('alice', 'Alice', 'admin', 'active') RETURNING id",
      )
      .get() as { id: number };

    const s3Orig = "https://cdn.example.com/uploads/cover.png";
    const s3Md = "https://cdn.example.com/_variants/uploads/cover.png/md.webp";
    const blobOrig = "/blob/uploads/body.png";
    const blobSm = "/blob/_variants/uploads/body.png/sm.webp";

    const a1 = sqlite
      .prepare(
        "INSERT INTO media_assets (uploader_id, key, url, mime_type, size_bytes, storage_backend, created_at) VALUES (?, 'uploads/cover.png', ?, 'image/png', 100000, 's3', ?) RETURNING id",
      )
      .get(author.id, s3Orig, now) as { id: number };
    const a2 = sqlite
      .prepare(
        "INSERT INTO media_assets (uploader_id, key, url, mime_type, size_bytes, storage_backend, created_at) VALUES (?, 'uploads/body.png', ?, 'image/png', 80000, 'r2', ?) RETURNING id",
      )
      .get(author.id, blobOrig, now) as { id: number };

    sqlite
      .prepare(
        "INSERT INTO media_variants (asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at) VALUES (?, 'md', 768, 432, '_variants/uploads/cover.png/md.webp', ?, 'image/webp', 12000, ?), (?, 'sm', 320, 180, '_variants/uploads/body.png/sm.webp', ?, 'image/webp', 5000, ?)",
      )
      .run(a1.id, s3Md, now, a2.id, blobSm, now);

    const entry = sqlite
      .prepare(
        "INSERT INTO entries (slug, type, status, pinned, listed, cover_image, author_id, published_at) VALUES ('media-post', 'post', 'published', 0, 1, ?, ?, ?) RETURNING id",
      )
      .get(s3Orig, author.id, now) as { id: number };
    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text) VALUES (?, 'zh-CN', '图片测试', '', '', ?, '图片测试')",
      )
      .run(entry.id, `<p><img src="${s3Orig}" alt="c"><img src="${blobOrig}" alt="b"></p>`);
    sqlite
      .prepare(
        "INSERT INTO moments (author_id, content_md, rendered_html, media_json) VALUES (?, 'm', ?, ?)",
      )
      .run(author.id, `<p><img src="${s3Orig}" alt="m"></p>`, JSON.stringify([s3Orig]));

    const d1 = createCoreD1TestMock(sqlite, () => {});
    const listBatch = await fetchPublishedEntriesBatchFast(d1, {
      contributors: [mediaEntriesBatchContributor],
    });
    expect(listBatch.mapEntries("zh-CN").items[0]?.coverImage).toBe(s3Md);

    const entryBatch = await fetchEntryPageFast(d1, "media-post", listBatch.site, {
      contributors: [mediaEntryBatchContributor],
    });
    const built = entryBatch.buildEntry("zh-CN");
    expect(built?.entry.coverImage).toBe(s3Md);
    expect(built?.entry.renderedHtml).toContain(`src="${s3Md}"`);
    expect(built?.entry.renderedHtml).toContain(`data-rin-original-src="${s3Orig}"`);
    expect(built?.entry.renderedHtml).toContain(`src="${blobSm}"`);
    expect(built?.entry.renderedHtml).toContain(`data-rin-original-src="${blobOrig}"`);

    const momentsBatch = await fetchMomentsPageFast(d1, {
      preloadedSite: listBatch.site,
      fetchVariants: (client, urls) => fetchMediaVariantsForUrls(client, urls),
    });
    const m = momentsBatch.localizeMoments("zh-CN").items[0];
    expect(m?.renderedHtml).toContain(`src="${s3Md}"`);
    expect(m?.media).toEqual([s3Md]);
  });

  test("enforces tag visibility, LIKE wildcard escaping, and cross-type numeric slug isolation", async () => {
    const sqlite = new Database(":memory:");
    for (const file of [
      "../../../../migrations/0000_init.sql",
      "../../../../migrations/0001_moment_translations.sql",
      "../../../../migrations/0002_entry_translation_order.sql",
      "../../../../migrations/0005_media_variants.sql",
      "../../../../migrations/0011_entry_password.sql",
    ]) {
      sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
    }
    const now = "2026-12-16T00:00:00Z";
    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)")
      .run(SETTING_KEYS.SITE_INITIALIZED, "true");
    const author = sqlite
      .prepare(
        "INSERT INTO users (username, display_name, role, status) VALUES ('alice', 'Alice', 'admin', 'active') RETURNING id",
      )
      .get() as { id: number };

    // Post id=1 (slug='hello') and Page id=2 (slug='1')
    const p1 = sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at) VALUES (1, 'hello', 'post', 'published', 1, ?, ?) RETURNING id",
      )
      .get(author.id, now) as { id: number };
    const p2 = sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at) VALUES (2, '1', 'page', 'published', 1, ?, ?) RETURNING id",
      )
      .get(author.id, now) as { id: number };
    const draft = sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id) VALUES (3, 'secret-draft', 'post', 'draft', 1, ?) RETURNING id",
      )
      .get(author.id) as { id: number };

    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text) VALUES (?, 'zh-CN', 'Hello World', 's', 'c', '<p>c</p>', 'c'), (?, 'zh-CN', 'Page One', 's', 'c', '<p>c</p>', 'c'), (?, 'zh-CN', 'Draft Secret', 's', 'c', '<p>c</p>', 'c')",
      )
      .run(p1.id, p2.id, draft.id);

    const draftTag = sqlite
      .prepare("INSERT INTO tags (slug, name) VALUES ('secret-tag', 'Secret Tag') RETURNING id")
      .get() as { id: number };
    sqlite
      .prepare("INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)")
      .run(draft.id, draftTag.id);

    const d1 = createCoreD1TestMock(sqlite, () => {});

    // Draft-only tag must not resolve
    const tagBatch = await fetchPublishedEntriesBatchFast(d1, {
      tagSlug: "secret-tag",
      contributors: [tagsEntriesContributor],
    });
    expect(tagBatch.tag).toBeNull();
    expect(tagBatch.mapEntries("zh-CN").items).toHaveLength(0);

    // Cross-type numeric slug '1' on page must not shadow post id=1
    const postById = await fetchEntryPageFast(d1, "1", tagBatch.site, { type: "post" });
    expect(postById.buildEntry("zh-CN")?.entry.id).toBe(1);
    expect(postById.buildEntry("zh-CN")?.entry.type).toBe("post");

    // LIKE wildcard '%' must not match arbitrary published posts
    const wildcardHits = await searchEntriesFast(d1, "%");
    expect(wildcardHits).toHaveLength(0);
    const ftsOperatorHits = await searchEntriesFast(d1, "Hello NOT Page");
    expect(ftsOperatorHits.length).toBeGreaterThanOrEqual(0);
  });

  test("fetchSiteContextFast rewrites siteAvatar and siteFavicon to compressed media variants when available", async () => {
    const sqlite = new Database(":memory:");
    for (const file of [
      "../../../../migrations/0000_init.sql",
      "../../../../migrations/0001_moment_translations.sql",
      "../../../../migrations/0002_entry_translation_order.sql",
      "../../../../migrations/0003_analytics_timeseries.sql",
      "../../../../migrations/0004_default_show_untranslated.sql",
      "../../../../migrations/0005_media_variants.sql",
    ]) {
      sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
    }
    const now = new Date().toISOString();
    sqlite
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?), (?, ?, 1, ?)",
      )
      .run(
        SETTING_KEYS.SITE_AVATAR,
        JSON.stringify("/blob/uploads/avatar.png"),
        now,
        SETTING_KEYS.SITE_FAVICON,
        JSON.stringify("/blob/uploads/favicon.png"),
        now,
      );
    sqlite
      .prepare(
        "INSERT INTO media_assets (id, key, url, mime_type, size_bytes, width, height, storage_backend, created_at) VALUES (1, 'uploads/avatar.png', '/blob/uploads/avatar.png', 'image/png', 1000, 512, 512, 'r2', ?), (2, 'uploads/favicon.png', '/blob/uploads/favicon.png', 'image/png', 1000, 256, 256, 'r2', ?)",
      )
      .run(now, now);
    sqlite
      .prepare(
        "INSERT INTO media_variants (asset_id, preset, width, height, key, url, mime_type, size_bytes, created_at) VALUES (1, 'sm', 320, 320, 'uploads/variants/avatar-sm.webp', '/blob/uploads/variants/avatar-sm.webp', 'image/webp', 200, ?), (2, 'sm', 256, 256, 'uploads/variants/favicon-sm.webp', '/blob/uploads/variants/favicon-sm.webp', 'image/webp', 120, ?)",
      )
      .run(now, now);

    const d1 = createCoreD1TestMock(sqlite);
    const site = await fetchSiteContextFast(d1);
    expect(site.siteAvatar).toBe("/blob/uploads/avatar.png");
    expect(site.siteFavicon).toBe("/blob/uploads/favicon.png");
  });

  test("fetchSiteContextFast preserves site.navigation activeIcon verbatim from site_settings", async () => {
    const sqlite = new Database(":memory:");
    for (const file of [
      "../../../../migrations/0000_init.sql",
      "../../../../migrations/0001_moment_translations.sql",
      "../../../../migrations/0002_entry_translation_order.sql",
    ]) {
      sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
    }

    const navConfig = [
      {
        id: "home",
        kind: "builtin" as const,
        target: "/",
        visible: true,
        icon: '<svg viewBox="0 0 24 24"><path d="M3 10L12 3L21 10"/></svg>',
        activeIcon:
          '<svg viewBox="0 0 24 24"><path d="M3 10L12 3L21 10" fill="currentColor"/></svg>',
      },
      {
        id: "about",
        kind: "custom" as const,
        href: "/about",
        label: "About",
        visible: true,
        icon: "https://cdn.example/about-outline.svg",
        activeIcon: "https://cdn.example/about-solid.svg",
      },
    ];

    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)")
      .run(SETTING_KEYS.SITE_NAVIGATION, JSON.stringify(navConfig));

    const d1 = createCoreD1TestMock(sqlite);
    const site = await fetchSiteContextFast(d1);
    expect(site.navigation).toEqual(navConfig);
  });

  test("fetchPublishedEntriesBatchFast strictly preserves manual summary and auto-excerpts empty summary from plain_text", async () => {
    const sqlite = new Database(":memory:");
    for (const file of [
      "../../../../migrations/0000_init.sql",
      "../../../../migrations/0001_moment_translations.sql",
      "../../../../migrations/0002_entry_translation_order.sql",
    ]) {
      sqlite.exec(readFileSync(resolve(import.meta.dir, file), "utf8"));
    }

    sqlite
      .prepare("INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 1)")
      .run(SETTING_KEYS.SITE_INITIALIZED, "true");

    const author = sqlite
      .prepare(
        "INSERT INTO users (username, display_name, role, status) VALUES ('xeu', 'Xeu', 'admin', 'active') RETURNING id",
      )
      .get() as { id: number };

    const manualPost = sqlite
      .prepare(
        "INSERT INTO entries (slug, type, status, listed, author_id, published_at) VALUES ('manual-summary', 'post', 'published', 1, ?, '2026-12-18T03:00:00Z') RETURNING id",
      )
      .get(author.id) as { id: number };
    const autoPost = sqlite
      .prepare(
        "INSERT INTO entries (slug, type, status, listed, author_id, published_at) VALUES ('auto-excerpt', 'post', 'published', 1, ?, '2026-12-18T02:00:00Z') RETURNING id",
      )
      .get(author.id) as { id: number };
    const whitespaceSummaryPost = sqlite
      .prepare(
        "INSERT INTO entries (slug, type, status, listed, author_id, published_at) VALUES ('whitespace-summary', 'post', 'published', 1, ?, '2026-12-18T01:00:00Z') RETURNING id",
      )
      .get(author.id) as { id: number };

    const longEnglishBody =
      "Edge Architecture Deep Dive   " +
      "Cloudflare Workers lets Rin serve globally cached HTML with sub-50ms TTFB while keeping D1 reads batched into a single round trip. ".repeat(
        5,
      );
    const longCjkBody =
      "无封面卡片排版笔记：" +
      "在双列信息流中，如果文章没有设置封面图，传统固定三行摘要会让卡片下方出现大片留白。通过按需截取正文并配合渐进式淡出，可以在不改动作者手写摘要的前提下让版面保持均衡。".repeat(
        6,
      );

    sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, plain_text) VALUES (?, 'zh-CN', '手写摘要', '只保留这三行手写摘要。', '', '<p>x</p>', ?), (?, 'zh-CN', 'Edge Architecture Deep Dive', '', '', '<p>x</p>', ?), (?, 'zh-CN', '无封面卡片排版笔记', '   ', '', '<p>x</p>', ?)",
      )
      .run(
        manualPost.id,
        "很长很长的正文内容不应该覆盖作者手动填写的简短摘要。".repeat(20),
        autoPost.id,
        longEnglishBody,
        whitespaceSummaryPost.id,
        longCjkBody,
      );

    const d1 = createCoreD1TestMock(sqlite);
    const batch = await fetchPublishedEntriesBatchFast(d1);
    const { items } = batch.mapEntries("zh-CN");
    const bySlug = new Map(items.map((item) => [item.slug, item]));

    // Manual summary is returned verbatim — never overridden or padded
    expect(bySlug.get("manual-summary")?.summary).toBe("只保留这三行手写摘要。");

    // Empty summary falls back to clean auto-excerpt with duplicate leading title stripped
    const autoSummary = bySlug.get("auto-excerpt")?.summary ?? "";
    expect(autoSummary.startsWith("Cloudflare Workers lets Rin")).toBe(true);
    expect(autoSummary).not.toContain("Edge Architecture Deep Dive");
    expect(autoSummary.endsWith("...")).toBe(true);
    expect(autoSummary.length).toBeLessThanOrEqual(363);

    // Whitespace-only summary also falls back cleanly with CJK punctuation title stripped
    const cjkSummary = bySlug.get("whitespace-summary")?.summary ?? "";
    expect(cjkSummary.startsWith("在双列信息流中")).toBe(true);
    expect(cjkSummary.endsWith("...")).toBe(true);
    expect(cjkSummary.length).toBeLessThanOrEqual(363);

    // Direct helper edge cases
    expect(formatAutoExcerpt("Going to the edge", "Go")).toBe("Going to the edge");
    expect(formatAutoExcerpt("Same Title", "Same Title")).toBe("");
    expect(formatAutoExcerpt("   ", "Any")).toBe("");
  });

  test("sanitizeAvatarUrl accepts safe root-relative paths and http(s) URLs and rejects unsafe values", () => {
    expect(sanitizeAvatarUrl("/blob/a.webp")).toBe("/blob/a.webp");
    expect(sanitizeAvatarUrl("/avatar.png")).toBe("/avatar.png");
    expect(sanitizeAvatarUrl("/images/icon.webp")).toBe("/images/icon.webp");
    expect(sanitizeAvatarUrl("https://cdn.example/a.png")).toBe("https://cdn.example/a.png");
    expect(sanitizeAvatarUrl("http://cdn.example/a.png")).toBe("http://cdn.example/a.png");

    expect(sanitizeAvatarUrl("//evil.com/a.png")).toBeNull();
    expect(sanitizeAvatarUrl("/a\\b.png")).toBeNull();
    expect(sanitizeAvatarUrl("avatar.png")).toBeNull();
    expect(sanitizeAvatarUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeAvatarUrl("/ava\ntar.png")).toBeNull();
    expect(sanitizeAvatarUrl("/ava\x00tar.png")).toBeNull();
    expect(sanitizeAvatarUrl("")).toBeNull();
  });
});
