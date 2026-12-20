import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SETTING_KEYS } from "@openrin/core";
import type { RinEnv } from "@openrin/server";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { buildTagPaths } from "../mirror/paths.ts";
import { prepareMirrorPlan } from "../mirror/plan.ts";
import { readMirrorManifest, writeMirrorManifest } from "../mirror/storage.ts";
import { finalizeSmallMirrorPlan } from "../mirror/sync-chunked-finalize.ts";
import { MANIFEST_KEY, type MirrorManifest } from "../mirror/types.ts";

function createTagMirrorEnv(params: {
  tags: Array<{ slug: string; cnt: number }>;
  manifestKeys: string[];
  entries?: Array<{ id: number; slug: string; type: "post" | "page"; listed: number }>;
}) {
  const bucketStore = new Map<string, string>([
    [
      MANIFEST_KEY,
      JSON.stringify({
        epoch: 1,
        updatedAt: "2026-12-19T00:00:00.000Z",
        keys: params.manifestKeys,
        entryKeys: { "1": ["post/hello/index.html", "zh-cn/post/hello/index.html"] },
      }),
    ],
  ]);

  const settingsRows = [
    {
      key: "i18n.config",
      value_json: JSON.stringify({ defaultLocale: "en", enabledLocales: ["en", "zh-CN"] }),
    },
    {
      key: "site.page_size",
      value_json: JSON.stringify(10),
    },
    {
      key: "modules.states",
      value_json: JSON.stringify({}),
    },
  ];

  const mockDb = {
    prepare(sql: string) {
      return {
        _sql: sql,
        bind() {
          return this;
        },
        async first() {
          return null;
        },
        async all() {
          if (sql.includes("FROM site_settings")) return { results: settingsRows };
          return { results: [] };
        },
      };
    },
    async batch(stmts: Array<{ _sql: string }>) {
      return stmts.map((stmt) => {
        if (stmt._sql.includes("FROM site_settings")) return { results: settingsRows };
        if (stmt._sql.includes("COUNT(*) AS cnt FROM entries")) return { results: [{ cnt: 25 }] };
        if (stmt._sql.includes("tags t")) return { results: params.tags };
        if (stmt._sql.includes("FROM entries WHERE")) {
          return {
            results: params.entries ?? [{ id: 1, slug: "hello", type: "post", listed: 1 }],
          };
        }
        return { results: [] };
      });
    },
  };

  const bucket = {
    async get(key: string) {
      const val = bucketStore.get(key);
      if (val === undefined) return null;
      return { text: async () => val };
    },
    async put(key: string, val: string) {
      bucketStore.set(key, val);
    },
    async delete() {},
  };

  return { DB: mockDb, SITE_BUCKET: bucket } as unknown as RinEnv;
}

function createSqliteTagMirrorEnv(seedSql = "") {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
  );
  sqlite.exec(`
    INSERT INTO users (id, username, email, display_name, password_hash, role)
    VALUES (1, 'admin', 'a@b.c', 'Admin', 'h', 'admin');
    INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES
      ('${SETTING_KEYS.I18N_CONFIG}', '{"defaultLocale":"en","enabledLocales":["en","zh-CN"]}', 1),
      ('${SETTING_KEYS.SITE_PAGE_SIZE}', '1', 1),
      ('${SETTING_KEYS.MODULES_STATES}', '{"tags":true}', 1);
  `);
  if (seedSql) sqlite.exec(seedSql);

  const store = new Map<string, string>();
  const bucket = {
    async get(key: string) {
      const val = store.get(key);
      if (val === undefined) return null;
      return { text: async () => val, etag: "etag-1" };
    },
    async put(key: string, val: string | Uint8Array) {
      store.set(key, typeof val === "string" ? val : new TextDecoder().decode(val));
      return null;
    },
    async delete(key: string | string[]) {
      if (Array.isArray(key)) {
        for (const k of key) store.delete(k);
      } else {
        store.delete(key);
      }
    },
    async head() {
      return null;
    },
    async list() {
      return { objects: [], truncated: false, delimitedPrefixes: [] };
    },
  } as unknown as R2Bucket;

  const db = createSqliteD1Mock(sqlite);
  return {
    sqlite,
    bucket,
    store,
    env: { DB: db, SITE_BUCKET: bucket } as unknown as RinEnv,
  };
}

describe("tags multi-page R2 mirror", () => {
  test("buildTagPaths generates localized /tags/:slug and /tags/:slug/page/2..N", () => {
    expect(buildTagPaths(["en", "zh-CN"], "en", "tech", 25, 10)).toEqual([
      "/tags/tech",
      "/tags/tech/page/2",
      "/tags/tech/page/3",
      "/zh-cn/tags/tech",
      "/zh-cn/tags/tech/page/2",
      "/zh-cn/tags/tech/page/3",
    ]);
  });

  test("full mirror plan includes multi-page tag detail routes", async () => {
    const env = createTagMirrorEnv({
      tags: [{ slug: "tech", cnt: 25 }],
      manifestKeys: [],
    });
    const plan = await prepareMirrorPlan(env, { scope: "full" });
    expect(plan).not.toBeNull();
    expect(plan!.pathsToWrite).toContain("/tags/tech");
    expect(plan!.pathsToWrite).toContain("/tags/tech/page/2");
    expect(plan!.pathsToWrite).toContain("/tags/tech/page/3");
    expect(plan!.pathsToWrite).toContain("/zh-cn/tags/tech/page/3");
  });

  test("incremental entry plan refreshes touched tag pages and prunes stale pages", async () => {
    const env = createTagMirrorEnv({
      tags: [{ slug: "tech", cnt: 15 }],
      manifestKeys: [
        "post/hello/index.html",
        "tags/tech/index.html",
        "tags/tech/page/2/index.html",
        "tags/tech/page/3/index.html",
        "zh-cn/tags/tech/page/3/index.html",
      ],
    });
    const plan = await prepareMirrorPlan(env, { scope: "entry", entryId: 1 });
    expect(plan).not.toBeNull();
    expect(plan!.pathsToWrite).toContain("/tags/tech");
    expect(plan!.pathsToWrite).toContain("/tags/tech/page/2");
    expect(plan!.pathsToWrite).toContain("/zh-cn/tags/tech/page/2");
    expect(plan!.keysToDelete).toEqual([
      "tags/tech/page/3/index.html",
      "zh-cn/tags/tech/page/3/index.html",
    ]);
  });

  test("full sync populates entryTags across keyset chunks and persists them in manifest", async () => {
    const { env, bucket, store } = createSqliteTagMirrorEnv(`
      INSERT INTO entries (id, slug, type, status, author_id, listed, published_at) VALUES
        (1, 'p1', 'post', 'published', 1, 1, '2026-01-01T00:00:00.000Z'),
        (2, 'p2', 'post', 'published', 1, 1, '2026-01-02T00:00:00.000Z'),
        (3, 'p3', 'post', 'draft', 1, 1, '2026-01-03T00:00:00.000Z'),
        (4, 'p4', 'post', 'published', 1, 0, '2026-01-04T00:00:00.000Z');
      INSERT INTO tags (id, slug, name) VALUES
        (1, 'tech', 'Tech'),
        (2, 'news', 'News'),
        (3, 'draft-only', 'Draft Only');
      INSERT INTO entry_tags (entry_id, tag_id) VALUES
        (1, 1), (1, 2), (2, 1), (3, 3), (4, 3);
    `);

    const fullPlan = await prepareMirrorPlan(env, { scope: "full" }, undefined, {
      entryTagsChunkSize: 2,
    });
    expect(fullPlan).not.toBeNull();
    expect(fullPlan!.entryTags).toEqual({
      "1": ["tech", "news"],
      "2": ["tech"],
    });

    await finalizeSmallMirrorPlan(bucket, env, "https://blog.example", fullPlan!, [], {
      startedAt: "2026-01-05T00:00:00.000Z",
      trackProgress: false,
    });
    const saved = await readMirrorManifest(bucket);
    expect(saved?.entryTags).toEqual({
      "1": ["tech", "news"],
      "2": ["tech"],
    });
    expect(JSON.parse(store.get(MANIFEST_KEY)!) as MirrorManifest).toMatchObject({
      entryTags: { "1": ["tech", "news"], "2": ["tech"] },
    });
  });

  test("entry edit invalidates removed shared tags, deletes emptied tag pages, and updates entryTags", async () => {
    const { sqlite, bucket, env } = createSqliteTagMirrorEnv(`
      INSERT INTO entries (id, slug, type, status, author_id, listed, published_at) VALUES
        (1, 'p1', 'post', 'published', 1, 1, '2026-01-01T00:00:00.000Z'),
        (2, 'p2', 'post', 'published', 1, 1, '2026-01-02T00:00:00.000Z');
      INSERT INTO tags (id, slug, name) VALUES
        (1, 'tech', 'Tech'),
        (2, 'solo', 'Solo'),
        (3, 'fresh', 'Fresh');
      INSERT INTO entry_tags (entry_id, tag_id) VALUES
        (1, 1), (1, 2), (2, 1);
    `);

    await writeMirrorManifest(bucket, {
      epoch: 1,
      keys: [
        "post/p1/index.html",
        "zh-cn/post/p1/index.html",
        "post/p2/index.html",
        "zh-cn/post/p2/index.html",
        "tags/index.html",
        "zh-cn/tags/index.html",
        "tags/tech/index.html",
        "zh-cn/tags/tech/index.html",
        "tags/tech/page/2/index.html",
        "zh-cn/tags/tech/page/2/index.html",
        "tags/solo/index.html",
        "zh-cn/tags/solo/index.html",
        "tags/solo/page/2/index.html",
      ],
      entryKeys: {
        "1": ["post/p1/index.html", "zh-cn/post/p1/index.html"],
        "2": ["post/p2/index.html", "zh-cn/post/p2/index.html"],
      },
      entryTags: {
        "1": ["tech", "solo"],
        "2": ["tech"],
      },
    });

    // Remove "tech" (shared with p2) and "solo" (only on p1), add "fresh"
    sqlite.exec(`
      DELETE FROM entry_tags WHERE entry_id = 1;
      INSERT INTO entry_tags (entry_id, tag_id) VALUES (1, 3);
    `);

    const plan = await prepareMirrorPlan(env, { scope: "entry", entryId: 1 });
    expect(plan).not.toBeNull();
    // Shared removed tag shrinks from 2 posts -> 1 post (pageSize=1), refreshing page 1 and deleting page 2
    expect(plan!.pathsToWrite).toContain("/tags/tech");
    expect(plan!.pathsToWrite).toContain("/zh-cn/tags/tech");
    expect(plan!.pathsToWrite).toContain("/tags/fresh");
    expect(plan!.pathsToWrite).toContain("/zh-cn/tags/fresh");
    expect(plan!.pathsToWrite).toContain("/tags");
    expect(plan!.pathsToWrite).toContain("/zh-cn/tags");
    expect(plan!.pathsToWrite).not.toContain("/tags/solo");
    expect(plan!.pathsToWrite).not.toContain("/zh-cn/tags/solo");

    expect(plan!.keysToDelete).toContain("tags/tech/page/2/index.html");
    expect(plan!.keysToDelete).toContain("zh-cn/tags/tech/page/2/index.html");
    expect(plan!.keysToDelete).toContain("tags/solo/index.html");
    expect(plan!.keysToDelete).toContain("zh-cn/tags/solo/index.html");
    expect(plan!.keysToDelete).toContain("tags/solo/page/2/index.html");
    expect(plan!.entryTags).toEqual({
      "1": ["fresh"],
      "2": ["tech"],
    });
  });

  test("entry unpublish and unlist invalidate prior tags and delete emptied /tags/:slug pages", async () => {
    const { sqlite, bucket, env } = createSqliteTagMirrorEnv(`
      INSERT INTO entries (id, slug, type, status, author_id, listed, published_at) VALUES
        (1, 'p1', 'post', 'published', 1, 1, '2026-01-01T00:00:00.000Z'),
        (2, 'p2', 'post', 'published', 1, 1, '2026-01-02T00:00:00.000Z'),
        (3, 'p3', 'post', 'published', 1, 1, '2026-01-03T00:00:00.000Z');
      INSERT INTO tags (id, slug, name) VALUES
        (1, 'tech', 'Tech'),
        (2, 'solo', 'Solo'),
        (3, 'unlisted-solo', 'Unlisted Solo');
      INSERT INTO entry_tags (entry_id, tag_id) VALUES
        (1, 1), (1, 2), (2, 1), (3, 3);
    `);

    await writeMirrorManifest(bucket, {
      epoch: 1,
      keys: [
        "post/p1/index.html",
        "zh-cn/post/p1/index.html",
        "post/p2/index.html",
        "zh-cn/post/p2/index.html",
        "post/p3/index.html",
        "zh-cn/post/p3/index.html",
        "tags/tech/index.html",
        "zh-cn/tags/tech/index.html",
        "tags/tech/page/2/index.html",
        "tags/solo/index.html",
        "zh-cn/tags/solo/index.html",
        "tags/unlisted-solo/index.html",
        "zh-cn/tags/unlisted-solo/index.html",
      ],
      entryKeys: {
        "1": ["post/p1/index.html", "zh-cn/post/p1/index.html"],
        "2": ["post/p2/index.html", "zh-cn/post/p2/index.html"],
        "3": ["post/p3/index.html", "zh-cn/post/p3/index.html"],
      },
      entryTags: {
        "1": ["tech", "solo"],
        "2": ["tech"],
        "3": ["unlisted-solo"],
      },
    });

    // Unpublish p1 (entry_tags rows still exist in DB)
    sqlite.exec("UPDATE entries SET status = 'draft' WHERE id = 1;");
    const unpublishPlan = await prepareMirrorPlan(env, { scope: "entry", entryId: 1 });
    expect(unpublishPlan).not.toBeNull();
    expect(unpublishPlan!.pathsToWrite).toContain("/tags/tech");
    expect(unpublishPlan!.pathsToWrite).toContain("/zh-cn/tags/tech");
    expect(unpublishPlan!.pathsToWrite).toContain("/tags");
    expect(unpublishPlan!.pathsToWrite).toContain("/zh-cn/tags");
    expect(unpublishPlan!.pathsToWrite).not.toContain("/tags/solo");
    expect(unpublishPlan!.keysToDelete).toEqual(
      expect.arrayContaining([
        "post/p1/index.html",
        "zh-cn/post/p1/index.html",
        "tags/tech/page/2/index.html",
        "tags/solo/index.html",
        "zh-cn/tags/solo/index.html",
      ]),
    );
    expect(unpublishPlan!.entryTags).toEqual({
      "2": ["tech"],
      "3": ["unlisted-solo"],
    });

    // Also test unlisting p3 (listed = 0 while status stays published)
    sqlite.exec("UPDATE entries SET listed = 0 WHERE id = 3;");
    const unlistPlan = await prepareMirrorPlan(env, { scope: "entry", entryId: 3 });
    expect(unlistPlan).not.toBeNull();
    expect(unlistPlan!.pathsToWrite).not.toContain("/tags/unlisted-solo");
    expect(unlistPlan!.pathsToWrite).toContain("/tags");
    expect(unlistPlan!.keysToDelete).toEqual(
      expect.arrayContaining([
        "tags/unlisted-solo/index.html",
        "zh-cn/tags/unlisted-solo/index.html",
      ]),
    );
    expect(unlistPlan!.entryTags).toEqual({
      "1": ["tech", "solo"],
      "2": ["tech"],
    });
  });

  test("entry delete invalidates shared tags and removes stale /tags/:slug when deleting the last post in a tag", async () => {
    const { sqlite, bucket, env } = createSqliteTagMirrorEnv(`
      INSERT INTO entries (id, slug, type, status, author_id, listed, published_at) VALUES
        (1, 'p1', 'post', 'published', 1, 1, '2026-01-01T00:00:00.000Z'),
        (2, 'p2', 'post', 'published', 1, 1, '2026-01-02T00:00:00.000Z');
      INSERT INTO tags (id, slug, name) VALUES
        (1, 'tech', 'Tech'),
        (2, 'last-tag', 'Last Tag');
      INSERT INTO entry_tags (entry_id, tag_id) VALUES
        (1, 1), (1, 2), (2, 1);
    `);

    await writeMirrorManifest(bucket, {
      epoch: 1,
      keys: [
        "post/p1/index.html",
        "zh-cn/post/p1/index.html",
        "post/p2/index.html",
        "zh-cn/post/p2/index.html",
        "tags/tech/index.html",
        "zh-cn/tags/tech/index.html",
        "tags/tech/page/2/index.html",
        "tags/last-tag/index.html",
        "zh-cn/tags/last-tag/index.html",
        "tags/last-tag/page/2/index.html",
      ],
      entryKeys: {
        "1": ["post/p1/index.html", "zh-cn/post/p1/index.html"],
        "2": ["post/p2/index.html", "zh-cn/post/p2/index.html"],
      },
      entryTags: {
        "1": ["tech", "last-tag"],
        "2": ["tech"],
      },
    });

    // Deleting p1 cascade-deletes its entry_tags rows; also delete the orphan tag row for last-tag
    sqlite.exec("DELETE FROM entries WHERE id = 1; DELETE FROM tags WHERE id = 2;");
    const deletePlan = await prepareMirrorPlan(env, { scope: "entry", entryId: 1 });
    expect(deletePlan).not.toBeNull();
    expect(deletePlan!.pathsToWrite).toContain("/tags/tech");
    expect(deletePlan!.pathsToWrite).toContain("/zh-cn/tags/tech");
    expect(deletePlan!.pathsToWrite).toContain("/tags");
    expect(deletePlan!.pathsToWrite).toContain("/zh-cn/tags");
    expect(deletePlan!.pathsToWrite).not.toContain("/tags/last-tag");
    expect(deletePlan!.pathsToWrite).not.toContain("/zh-cn/tags/last-tag");

    expect(deletePlan!.keysToDelete).toEqual(
      expect.arrayContaining([
        "post/p1/index.html",
        "zh-cn/post/p1/index.html",
        "tags/tech/page/2/index.html",
        "tags/last-tag/index.html",
        "zh-cn/tags/last-tag/index.html",
        "tags/last-tag/page/2/index.html",
      ]),
    );
    expect(deletePlan!.baseKeys).not.toContain("tags/last-tag/index.html");
    expect(deletePlan!.baseKeys).not.toContain("zh-cn/tags/last-tag/index.html");
    expect(deletePlan!.entryTags).toEqual({ "2": ["tech"] });

    // Non-entry scopes preserve existing entryTags in the manifest
    const friendsPlan = await prepareMirrorPlan(env, { scope: "friends" });
    expect(friendsPlan?.entryTags).toEqual({
      "1": ["tech", "last-tag"],
      "2": ["tech"],
    });
  });
});
