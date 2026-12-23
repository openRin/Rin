import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { DEFAULT_R2_CACHE_CONFIG, normalizeR2CacheConfig } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { RinEnv } from "@openrin/server";
import * as webHostMod from "@openrin/web-host";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../../../.rin/generated/plugin-migrations.ts";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { publicPathToR2Key } from "../mirror/paths.ts";
import { type PreparedMirrorPlan, prepareMirrorPlan } from "../mirror/plan.ts";
import { MANIFEST_KEY, type MirrorManifest, type MirrorMutationHint } from "../mirror/types.ts";

interface FixtureOptions {
  locales?: string[];
  defaultLocale?: string;
  pageSize?: number;
  modules?: Record<string, boolean>;
  initialized?: boolean;
  manifest?: MirrorManifest | null;
  seedSql?: string;
  dropTables?: string[];
  hasBucket?: boolean;
}

function createFixture(opts: FixtureOptions = {}) {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const m of [...BUNDLED_MIGRATIONS, ...BUNDLED_PLUGIN_MIGRATIONS]) {
    sqlite.exec(m.sql);
  }
  sqlite.exec(`
    INSERT INTO users (id, username, email, display_name, password_hash, role)
    VALUES (1, 'admin', 'a@b.c', 'Admin', 'h', 'admin');
    INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES
      ('${SETTING_KEYS.I18N_CONFIG}', '${JSON.stringify({
        defaultLocale: opts.defaultLocale ?? "en",
        enabledLocales: opts.locales ?? ["en", "zh-CN"],
      })}', 1),
      ('${SETTING_KEYS.SITE_PAGE_SIZE}', '${JSON.stringify(opts.pageSize ?? 2)}', 1),
      ('${SETTING_KEYS.MODULES_STATES}', '${JSON.stringify(
        opts.modules ?? { tags: true, categories: true, moments: true, friends: true },
      )}', 1);
  `);
  if (opts.initialized !== false) {
    sqlite.exec(
      `INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES ('${SETTING_KEYS.SITE_INITIALIZED}', 'true', 1);`,
    );
  }
  if (opts.seedSql) sqlite.exec(opts.seedSql);
  if (opts.dropTables?.length) {
    sqlite.exec("PRAGMA foreign_keys = OFF;");
    for (const table of opts.dropTables) {
      sqlite.exec(`DROP TABLE IF EXISTS ${table};`);
    }
    sqlite.exec("PRAGMA foreign_keys = ON;");
  }

  const bucketStore = new Map<string, string>();
  if (opts.manifest) {
    bucketStore.set(MANIFEST_KEY, JSON.stringify(opts.manifest));
  }
  const bucket = {
    async get(key: string) {
      const val = bucketStore.get(key);
      return val === undefined ? null : { text: async () => val, etag: "etag-1" };
    },
    async put(key: string, val: string | Uint8Array) {
      bucketStore.set(key, typeof val === "string" ? val : new TextDecoder().decode(val));
      return null;
    },
    async delete(key: string | string[]) {
      for (const k of Array.isArray(key) ? key : [key]) bucketStore.delete(k);
    },
  };

  const baseDb = createSqliteD1Mock(sqlite);
  let prepareCalls = 0;
  let batchCalls = 0;
  const db = new Proxy(baseDb, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (...args: Parameters<D1Database["prepare"]>) => {
          prepareCalls += 1;
          return target.prepare(...args);
        };
      }
      if (prop === "batch") {
        return (...args: Parameters<D1Database["batch"]>) => {
          batchCalls += 1;
          return target.batch(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const env = {
    DB: db,
    ...(opts.hasBucket === false ? {} : { SITE_BUCKET: bucket }),
  } as unknown as RinEnv;

  return {
    env,
    sqlite,
    stats: () => ({ prepareCalls, batchCalls }),
    close: () => sqlite.close(),
  };
}

function assertPlanInvariants(plan: PreparedMirrorPlan): void {
  expect(new Set(plan.pathsToWrite).size).toBe(plan.pathsToWrite.length);
  expect(new Set(plan.keysToDelete).size).toBe(plan.keysToDelete.length);
  expect(new Set(plan.baseKeys).size).toBe(plan.baseKeys.length);

  const deleteSet = new Set(plan.keysToDelete);
  const plannedKeys = new Set(plan.pathsToWrite.map(publicPathToR2Key));
  expect(plannedKeys.size).toBe(plan.pathsToWrite.length);

  for (const k of plan.baseKeys) {
    expect(deleteSet.has(k)).toBe(false);
  }
  for (const keys of Object.values(plan.entryKeys)) {
    for (const k of keys) expect(deleteSet.has(k)).toBe(false);
  }
  if (plan.pluginKeys) {
    for (const keys of Object.values(plan.pluginKeys)) {
      for (const k of keys) expect(deleteSet.has(k)).toBe(false);
    }
  }
  // [suspect: old-code-quirk] incremental scopes prune keysToDelete from prevHashes,
  // whereas full scope currently copies prev.hashes verbatim (see plan.ts full-sync return).
  if (plan.scope !== "full" && plan.prevHashes) {
    for (const k of Object.keys(plan.prevHashes)) {
      expect(deleteSet.has(k)).toBe(false);
    }
  }
  for (const k of plan.keysToDelete) {
    expect(plannedKeys.has(k)).toBe(false);
  }
}

function sortedPlanShape(plan: PreparedMirrorPlan) {
  return {
    scope: plan.scope,
    pathsToWrite: [...plan.pathsToWrite].sort(),
    keysToDelete: [...plan.keysToDelete].sort(),
    baseKeys: [...plan.baseKeys].sort(),
    entryKeys: Object.fromEntries(
      Object.entries(plan.entryKeys)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, [...v].sort()]),
    ),
    entryTags: plan.entryTags
      ? Object.fromEntries(
          Object.entries(plan.entryTags)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => [k, [...v].sort()]),
        )
      : undefined,
  };
}

const RICH_SEED = `
  INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, updated_at) VALUES
    (1, 'alpha', 'post', 'published', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
    (2, 'beta', 'post', 'published', 1, 1, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z'),
    (3, 'gamma', 'post', 'published', 1, 1, '2026-01-03T00:00:00.000Z', '2026-01-03T00:00:00.000Z'),
    (4, 'about', 'page', 'published', 1, 1, '2026-01-04T00:00:00.000Z', '2026-01-04T00:00:00.000Z'),
    (5, 'draft-post', 'post', 'draft', 1, 1, NULL, '2026-01-05T00:00:00.000Z'),
    (6, 'unlisted-post', 'post', 'published', 0, 1, '2026-01-06T00:00:00.000Z', '2026-01-06T00:00:00.000Z');
  INSERT INTO tags (id, slug, name) VALUES
    (10, 'ts', 'TypeScript'),
    (20, 'edge', 'Edge');
  INSERT INTO entry_tags (entry_id, tag_id) VALUES
    (1, 10), (1, 20), (2, 10), (3, 10), (5, 20), (6, 20);
  INSERT INTO categories (id, slug, name) VALUES (1, 'notes', 'Notes');
  INSERT INTO moments (id, author_id, content_md, rendered_html, created_at) VALUES
    (1, 1, 'm1', '<p>m1</p>', '2026-01-01T00:00:00.000Z'),
    (2, 1, 'm2', '<p>m2</p>', '2026-01-02T00:00:00.000Z');
`;

describe("r2-mirror plan invariants (black-box)", () => {
  test("returns null when mirror bucket is missing or scope is none", async () => {
    const noBucket = createFixture({ hasBucket: false });
    try {
      expect(await prepareMirrorPlan(noBucket.env, { scope: "full" })).toBeNull();
    } finally {
      noBucket.close();
    }

    const withBucket = createFixture();
    try {
      expect(await prepareMirrorPlan(withBucket.env, { scope: "none" })).toBeNull();
    } finally {
      withBucket.close();
    }
  });

  test("full sync output is chunk-size invariant and satisfies core set invariants", async () => {
    const f1 = createFixture({
      seedSql: RICH_SEED,
      manifest: {
        epoch: 1,
        keys: ["index.html", "stale-page/index.html"],
        entryKeys: { "99": ["stale-page/index.html"] },
        hashes: { "index.html": "h1", "stale-page/index.html": "h2" },
      },
    });
    const f2 = createFixture({
      seedSql: RICH_SEED,
      manifest: {
        epoch: 1,
        keys: ["index.html", "stale-page/index.html"],
        entryKeys: { "99": ["stale-page/index.html"] },
        hashes: { "index.html": "h1", "stale-page/index.html": "h2" },
      },
    });
    try {
      const pDefault = await prepareMirrorPlan(f1.env, { scope: "full" });
      const pTiny = await prepareMirrorPlan(f2.env, { scope: "full" }, undefined, {
        entriesChunkSize: 1,
        entryTagsChunkSize: 1,
      });
      expect(pDefault).not.toBeNull();
      expect(pTiny).not.toBeNull();
      assertPlanInvariants(pDefault!);
      assertPlanInvariants(pTiny!);
      expect(sortedPlanShape(pTiny!)).toEqual(sortedPlanShape(pDefault!));
      // Draft entries are excluded; listed & unlisted published entries are included.
      expect(pDefault!.entryKeys["5"]).toBeUndefined();
      expect(pDefault!.entryKeys["6"]).toBeDefined();
      // Only listed published posts populate entryTags.
      expect(pDefault!.entryTags?.["5"]).toBeUndefined();
      expect(pDefault!.entryTags?.["6"]).toBeUndefined();
      expect(pDefault!.entryTags?.["1"]?.sort()).toEqual(["edge", "ts"]);
      // Stale key is scheduled for deletion (full-scope prevHashes pruning is flagged [suspect] in assertPlanInvariants).
      expect(pDefault!.keysToDelete).toContain("stale-page/index.html");
      // Prior manifest hashes retained for live keys (full sync hash-skipping).
      expect(pDefault!.prevHashes?.["index.html"]).toBe("h1");
      // Unlisted/draft keys do not stay in baseKeys.
      expect(pDefault!.baseKeys).toEqual([]);
      // Core home path is included.
      expect(pDefault!.pathsToWrite).toContain("/");
    } finally {
      f1.close();
      f2.close();
    }
  });

  test("deps scope reuses manifest fast path, escalates on structuralTables or missing manifest, and skips uninitialized sites", async () => {
    const manifest: MirrorManifest = {
      epoch: 1,
      keys: ["index.html", "archive/index.html"],
      entryKeys: { "1": ["post/alpha/index.html"] },
      entryTags: { "1": ["ts"] },
      hashes: { "index.html": "abc" },
    };

    const fast = createFixture({ seedSql: RICH_SEED, manifest });
    try {
      const plan = await prepareMirrorPlan(fast.env, {
        scope: "deps",
        paths: ["/", "/about", "/", ""],
      });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      expect(plan!.scope).toBe("deps");
      expect([...plan!.pathsToWrite].sort()).toEqual(["/", "/about"]);
      expect(plan!.prevHashes).toEqual({ "index.html": "abc" });
      expect(await prepareMirrorPlan(fast.env, { scope: "deps", paths: ["", ""] })).toBeNull();
    } finally {
      fast.close();
    }

    const missingManifest = createFixture({ seedSql: RICH_SEED, manifest: null });
    try {
      const plan = await prepareMirrorPlan(missingManifest.env, {
        scope: "deps",
        paths: ["/"],
      });
      expect(plan?.scope).toBe("full");
      assertPlanInvariants(plan!);
    } finally {
      missingManifest.close();
    }

    const escalate = createFixture({ seedSql: RICH_SEED, manifest });
    try {
      const plan = await prepareMirrorPlan(escalate.env, {
        scope: "deps",
        paths: ["/"],
        structuralTables: ["entries"],
      });
      expect(plan?.scope).toBe("full");
      assertPlanInvariants(plan!);
    } finally {
      escalate.close();
    }

    const uninit = createFixture({ seedSql: RICH_SEED, initialized: false, manifest: null });
    try {
      expect(await prepareMirrorPlan(uninit.env, { scope: "deps", paths: ["/"] })).toBeNull();
      const full = await prepareMirrorPlan(uninit.env, { scope: "full" });
      expect(full?.scope).toBe("full");
    } finally {
      uninit.close();
    }
  });

  test("disabling modules omits their paths and cleans up stale moments/friends keys", async () => {
    const f = createFixture({
      seedSql: RICH_SEED,
      modules: { tags: false, categories: false, moments: false, friends: false },
      manifest: {
        epoch: 1,
        keys: [
          "index.html",
          "moments/index.html",
          "moments/page/2/index.html",
          "zh-cn/moments/index.html",
          "friends/index.html",
          "zh-cn/friends/index.html",
        ],
        entryKeys: {},
        hashes: {
          "moments/index.html": "m1",
          "friends/index.html": "f1",
        },
      },
    });
    try {
      const full = await prepareMirrorPlan(f.env, { scope: "full" });
      expect(full).not.toBeNull();
      assertPlanInvariants(full!);
      expect(full!.pathsToWrite.some((p) => p.includes("/moments"))).toBe(false);
      expect(full!.pathsToWrite.some((p) => p.includes("/friends"))).toBe(false);
      expect(full!.pathsToWrite.some((p) => p.includes("/categories"))).toBe(false);
      // Tag detail pages are omitted when tags module is disabled.
      // [suspect] buildCorePaths currently still emits the bare /tags index route.
      expect(full!.pathsToWrite.some((p) => p.includes("/tags/"))).toBe(false);

      const moments = await prepareMirrorPlan(f.env, { scope: "moments" });
      expect(moments).not.toBeNull();
      assertPlanInvariants(moments!);
      expect(moments!.pathsToWrite).toEqual([]);
      expect(moments!.keysToDelete.sort()).toEqual([
        "moments/index.html",
        "moments/page/2/index.html",
        "zh-cn/moments/index.html",
      ]);

      const friends = await prepareMirrorPlan(f.env, { scope: "friends" });
      expect(friends).not.toBeNull();
      assertPlanInvariants(friends!);
      expect(friends!.pathsToWrite).toEqual([]);
      expect(friends!.keysToDelete.sort()).toEqual([
        "friends/index.html",
        "zh-cn/friends/index.html",
      ]);
    } finally {
      f.close();
    }
  });

  test("missing optional tables degrade gracefully while unrelated DB errors propagate", async () => {
    const missing = createFixture({
      seedSql: `
        INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, updated_at) VALUES
          (1, 'hello', 'post', 'published', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      `,
      dropTables: ["moments", "categories", "entry_tags", "tags"],
    });
    try {
      const plan = await prepareMirrorPlan(missing.env, { scope: "full" });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      expect(plan!.entryKeys["1"]).toBeDefined();
    } finally {
      missing.close();
    }

    const brokenDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            throw new Error("D1 connection reset");
          },
          async all() {
            throw new Error("D1 connection reset");
          },
        };
      },
      async batch() {
        throw new Error("D1 connection reset");
      },
    };
    const bucket = {
      async get() {
        return null;
      },
      async put() {},
      async delete() {},
    };
    const env = { DB: brokenDb, SITE_BUCKET: bucket } as unknown as RinEnv;
    await expect(prepareMirrorPlan(env, { scope: "full" })).rejects.toThrow("D1 connection reset");
  });

  test("entry scope handles hot tier, pure static page update, deletion cleanup, and invalid IDs", async () => {
    const manifest: MirrorManifest = {
      epoch: 1,
      keys: [
        "index.html",
        "post/alpha/index.html",
        "zh-cn/post/alpha/index.html",
        "about/index.html",
        "zh-cn/about/index.html",
        "tags/edge/index.html",
        "zh-cn/tags/edge/index.html",
        "tags/ts/index.html",
        "zh-cn/tags/ts/index.html",
      ],
      entryKeys: {
        "1": ["post/alpha/index.html", "zh-cn/post/alpha/index.html"],
        "4": ["about/index.html", "zh-cn/about/index.html"],
        "999": ["post/deleted/index.html", "zh-cn/post/deleted/index.html"],
      },
      entryTags: {
        "1": ["ts", "edge"],
        "999": ["ghost-tag"],
      },
      hashes: { "post/deleted/index.html": "old-hash" },
    };

    const f = createFixture({ seedSql: RICH_SEED, manifest });
    try {
      expect(await prepareMirrorPlan(f.env, { scope: "entry", entryIds: [0, -1, 1.5] })).toBeNull();
      expect(await prepareMirrorPlan(f.env, { scope: "comment" })).toBeNull();

      const hot = await prepareMirrorPlan(f.env, { scope: "entry", tier: "hot", entryId: 1 });
      expect(hot).not.toBeNull();
      assertPlanInvariants(hot!);
      expect([...(hot!.entryTags?.["1"] ?? [])].sort()).toEqual(["edge", "ts"]);
      expect(hot!.pathsToWrite).toContain("/");
      expect(hot!.pathsToWrite).toContain("/zh-cn/");
      expect(hot!.pathsToWrite.some((p) => p.includes("/archive"))).toBe(false);

      const staticPage = await prepareMirrorPlan(f.env, { scope: "entry", entryId: 4 });
      expect(staticPage).not.toBeNull();
      assertPlanInvariants(staticPage!);
      expect(staticPage!.pathsToWrite.sort()).toEqual(["/about", "/sitemap.xml", "/zh-cn/about"]);
      expect(staticPage!.keysToDelete).toEqual([]);

      const deleted = await prepareMirrorPlan(f.env, { scope: "entry", entryId: 999 });
      expect(deleted).not.toBeNull();
      assertPlanInvariants(deleted!);
      expect(deleted!.entryKeys["999"]).toBeUndefined();
      expect(deleted!.entryTags?.["999"]).toBeUndefined();
      expect(deleted!.keysToDelete).toContain("post/deleted/index.html");
      expect(deleted!.pathsToWrite).toContain("/tags");
      expect(deleted!.pathsToWrite).toContain("/zh-cn/tags");
    } finally {
      f.close();
    }
  });

  test("embed and plugin scopes handle missing identifiers and missing entry_embeds table cleanly", async () => {
    const manifest: MirrorManifest = {
      epoch: 1,
      keys: ["index.html"],
      entryKeys: {},
      pluginKeys: { demo: ["demo/index.html"] },
    };
    const f = createFixture({
      seedSql: RICH_SEED,
      manifest,
      dropTables: ["entry_embeds"],
    });
    try {
      expect(await prepareMirrorPlan(f.env, { scope: "plugin" })).toBeNull();
      const missingTableEmbed = await prepareMirrorPlan(f.env, {
        scope: "embed",
        embedType: "poll",
        embedKey: "p1",
      });
      expect(missingTableEmbed).not.toBeNull();
      assertPlanInvariants(missingTableEmbed!);
      expect(missingTableEmbed!.pathsToWrite).toEqual([]);
    } finally {
      f.close();
    }

    const hints: MirrorMutationHint[] = [
      { scope: "comment", entryIds: [1, 1, 2] },
      { scope: "moments" },
      { scope: "friends" },
    ];
    const f2 = createFixture({ seedSql: RICH_SEED, manifest });
    try {
      for (const hint of hints) {
        const plan = await prepareMirrorPlan(f2.env, hint);
        expect(plan).not.toBeNull();
        assertPlanInvariants(plan!);
      }
    } finally {
      f2.close();
    }
  });

  test("entry scope rebuilds /tags when tags are added and keeps /tags untouched when unchanged", async () => {
    const baseManifest: MirrorManifest = {
      epoch: 1,
      keys: ["index.html", "tags/ts/index.html", "tags/edge/index.html"],
      entryKeys: { "2": ["post/beta/index.html", "zh-cn/post/beta/index.html"] },
      entryTags: { "1": ["edge", "ts"], "2": ["ts"] },
    };

    const unchanged = createFixture({ seedSql: RICH_SEED, manifest: baseManifest });
    try {
      const plan = await prepareMirrorPlan(unchanged.env, { scope: "entry", entryId: 1 });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      // Same tag set in reversed order must be detected as unchanged.
      expect(plan!.pathsToWrite).not.toContain("/tags");
      expect(plan!.pathsToWrite).not.toContain("/zh-cn/tags");
      expect(plan!.pathsToWrite).toContain("/tags/ts");
      expect(plan!.pathsToWrite).toContain("/tags/edge");
      expect(plan!.entryTags?.["1"]?.slice().sort()).toEqual(["edge", "ts"]);
    } finally {
      unchanged.close();
    }

    const added = createFixture({
      seedSql: `${RICH_SEED}
        INSERT INTO entry_tags (entry_id, tag_id) VALUES (2, 20);`,
      manifest: baseManifest,
    });
    try {
      const plan = await prepareMirrorPlan(added.env, { scope: "entry", entryId: 2 });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      expect(plan!.entryTags?.["2"]?.slice().sort()).toEqual(["edge", "ts"]);
      expect(plan!.pathsToWrite).toContain("/tags");
      expect(plan!.pathsToWrite).toContain("/zh-cn/tags");
      expect(plan!.pathsToWrite).toContain("/tags/edge");
      expect(plan!.keysToDelete).toEqual([]);
    } finally {
      added.close();
    }
  });

  test("entry scope deletes tag page and rebuilds /tags when removing a tag or deleting its last entry", async () => {
    const tagManifest: MirrorManifest = {
      epoch: 1,
      keys: [
        "index.html",
        "tags/edge/index.html",
        "zh-cn/tags/edge/index.html",
        "tags/edge/page/2/index.html",
      ],
      entryKeys: { "1": ["post/alpha/index.html", "zh-cn/post/alpha/index.html"] },
      entryTags: { "1": ["edge", "ts"] },
      hashes: { "tags/edge/index.html": "edge-hash", "index.html": "home-hash" },
    };

    const removedTag = createFixture({
      seedSql: `${RICH_SEED}
        DELETE FROM entry_tags WHERE entry_id = 1 AND tag_id = 20;`,
      manifest: tagManifest,
    });
    try {
      const plan = await prepareMirrorPlan(removedTag.env, { scope: "entry", entryId: 1 });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      expect(plan!.entryTags?.["1"]).toEqual(["ts"]);
      expect(plan!.pathsToWrite).toContain("/tags");
      expect(plan!.pathsToWrite).toContain("/zh-cn/tags");
      expect(plan!.pathsToWrite).not.toContain("/tags/edge");
      expect(plan!.pathsToWrite).not.toContain("/zh-cn/tags/edge");
      for (const key of [
        "tags/edge/index.html",
        "zh-cn/tags/edge/index.html",
        "tags/edge/page/2/index.html",
      ]) {
        expect(plan!.keysToDelete).toContain(key);
        expect(plan!.baseKeys).not.toContain(key);
      }
      expect(plan!.prevHashes?.["tags/edge/index.html"]).toBeUndefined();
      expect(plan!.prevHashes?.["index.html"]).toBe("home-hash");
    } finally {
      removedTag.close();
    }

    const lastEntryManifest: MirrorManifest = {
      epoch: 1,
      keys: [
        "index.html",
        "tags/solo-only/index.html",
        "zh-cn/tags/solo-only/index.html",
        "tags/solo-only/page/2/index.html",
      ],
      entryKeys: { "3": ["post/gamma/index.html", "zh-cn/post/gamma/index.html"] },
      entryTags: { "3": ["solo-only"] },
    };
    const deletedLastEntry = createFixture({
      seedSql: `${RICH_SEED}
        INSERT INTO tags (id, slug, name) VALUES (30, 'solo-only', 'Solo Only');
        INSERT INTO entry_tags (entry_id, tag_id) VALUES (3, 30);
        DELETE FROM entries WHERE id = 3;`,
      manifest: lastEntryManifest,
    });
    try {
      const plan = await prepareMirrorPlan(deletedLastEntry.env, {
        scope: "entry",
        entryIds: [3, 3],
      });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      expect(plan!.entryKeys["3"]).toBeUndefined();
      expect(plan!.entryTags?.["3"]).toBeUndefined();
      expect(plan!.pathsToWrite).toContain("/tags");
      expect(plan!.pathsToWrite).toContain("/zh-cn/tags");
      expect(plan!.pathsToWrite).not.toContain("/tags/solo-only");
      expect(plan!.pathsToWrite).not.toContain("/post/gamma");
      expect(plan!.pathsToWrite).not.toContain("/zh-cn/post/gamma");
      for (const key of [
        "post/gamma/index.html",
        "zh-cn/post/gamma/index.html",
        "tags/solo-only/index.html",
        "zh-cn/tags/solo-only/index.html",
        "tags/solo-only/page/2/index.html",
      ]) {
        expect(plan!.keysToDelete).toContain(key);
        expect(plan!.baseKeys).not.toContain(key);
      }
      expect(plan!.baseKeys).toContain("index.html");
    } finally {
      deletedLastEntry.close();
    }
  });

  test("entry scope for a post converted to a page skips pure-static shortcut when prev keys are post keys", async () => {
    const postConverted: MirrorManifest = {
      epoch: 1,
      keys: ["post/about/index.html", "zh-cn/post/about/index.html", "index.html"],
      entryKeys: { "4": ["post/about/index.html", "zh-cn/post/about/index.html"] },
      hashes: { "post/about/index.html": "old-post-hash" },
    };
    const f = createFixture({ seedSql: RICH_SEED, manifest: postConverted });
    try {
      const plan = await prepareMirrorPlan(f.env, { scope: "entry", entryId: 4 });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      expect(plan!.entryKeys["4"]?.slice().sort()).toEqual([
        "about/index.html",
        "zh-cn/about/index.html",
      ]);
      expect(plan!.keysToDelete.sort()).toEqual([
        "post/about/index.html",
        "zh-cn/post/about/index.html",
      ]);
      expect(plan!.prevHashes?.["post/about/index.html"]).toBeUndefined();
      for (const p of ["/", "/zh-cn/", "/archive", "/zh-cn/archive", "/about", "/zh-cn/about"]) {
        expect(plan!.pathsToWrite).toContain(p);
      }
    } finally {
      f.close();
    }

    const localizedPrevOnly = createFixture({
      seedSql: RICH_SEED,
      manifest: {
        epoch: 1,
        keys: ["zh-cn/post/about/index.html"],
        entryKeys: { "4": ["zh-cn/post/about/index.html"] },
      },
    });
    try {
      const plan = await prepareMirrorPlan(localizedPrevOnly.env, { scope: "entry", entryId: 4 });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      expect(plan!.keysToDelete).toEqual(["zh-cn/post/about/index.html"]);
      expect(plan!.pathsToWrite).toContain("/archive");
      expect(plan!.pathsToWrite).toContain("/");
    } finally {
      localizedPrevOnly.close();
    }
  });

  test("entry scope merges idChunks results identically across >80 unique IDs and chunk boundaries", async () => {
    const count = 175;
    const entryValues: string[] = [];
    const tagValues: string[] = [];
    const entryTagValues: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const id = 1000 + i;
      entryValues.push(
        `(${id}, 'bulk-${i}', 'post', 'published', 1, 1, '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z')`,
      );
      if (i < 90) {
        tagValues.push(`(${2000 + i}, 'bulk-tag-${i}', 'Bulk Tag ${i}')`);
      }
      entryTagValues.push(`(${id}, ${2000 + (i % 90)})`);
    }
    const manifestEntryKeys: Record<string, string[]> = {};
    const manifestEntryTags: Record<string, string[]> = {};
    for (let i = 0; i < count; i += 1) {
      manifestEntryTags[String(1000 + i)] =
        i === 0 || i === 174 ? [`stale-manifest-tag-${i}`] : [`bulk-tag-${i % 90}`];
      if (i % 5 === 0) {
        manifestEntryKeys[String(1000 + i)] = [
          `post/stale-bulk-${i}/index.html`,
          `zh-cn/post/stale-bulk-${i}/index.html`,
        ];
      }
    }
    const manifestKeys = Object.values(manifestEntryKeys)
      .flat()
      .concat(["index.html", "untouched/index.html"]);

    const f = createFixture({
      seedSql: `
        INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, updated_at) VALUES
          ${entryValues.join(",\n          ")};
        INSERT INTO tags (id, slug, name) VALUES
          ${tagValues.join(",\n          ")};
        INSERT INTO entry_tags (entry_id, tag_id) VALUES
          ${entryTagValues.join(",\n          ")};
      `,
      manifest: {
        epoch: 1,
        keys: manifestKeys,
        entryKeys: manifestEntryKeys,
        entryTags: manifestEntryTags,
        hashes: { "post/stale-bulk-0/index.html": "stale-0", "index.html": "keep-me" },
      },
    });
    try {
      const uniqueIds = Array.from({ length: count }, (_, i) => 1000 + i);
      // Duplicates interleaved across >80 unique IDs force multiple chunks of size 80.
      const withDuplicates = [...uniqueIds, ...uniqueIds.slice(0, 45), ...uniqueIds.slice(80, 100)];
      const forward = await prepareMirrorPlan(f.env, {
        scope: "entry",
        entryIds: withDuplicates,
      });
      const reversed = await prepareMirrorPlan(f.env, {
        scope: "entry",
        entryIds: [...uniqueIds].reverse(),
      });
      expect(forward).not.toBeNull();
      expect(reversed).not.toBeNull();
      assertPlanInvariants(forward!);
      assertPlanInvariants(reversed!);
      expect(sortedPlanShape(forward!)).toEqual(sortedPlanShape(reversed!));

      for (let i = 0; i < count; i += 1) {
        expect(forward!.entryKeys[String(1000 + i)]?.slice().sort()).toEqual(
          [`post/bulk-${i}/index.html`, `zh-cn/post/bulk-${i}/index.html`].sort(),
        );
      }
      // Spot-check IDs straddling the 80 / 160 chunk boundaries.
      for (const i of [0, 79, 80, 89, 90, 159, 160, 174]) {
        expect(forward!.pathsToWrite).toContain(`/post/bulk-${i}`);
        expect(forward!.pathsToWrite).toContain(`/zh-cn/post/bulk-${i}`);
      }
      for (let i = 0; i < count; i += 5) {
        expect(forward!.keysToDelete).toContain(`post/stale-bulk-${i}/index.html`);
        expect(forward!.keysToDelete).toContain(`zh-cn/post/stale-bulk-${i}/index.html`);
        expect(forward!.baseKeys).not.toContain(`post/stale-bulk-${i}/index.html`);
      }
      expect(forward!.prevHashes?.["post/stale-bulk-0/index.html"]).toBeUndefined();
      expect(forward!.prevHashes?.["index.html"]).toBe("keep-me");
      expect(forward!.baseKeys.sort()).toEqual(["index.html", "untouched/index.html"]);
      expect(forward!.pathsToWrite).toContain("/tags/bulk-tag-0");
      expect(forward!.pathsToWrite).toContain("/tags/bulk-tag-89");
      expect(forward!.pathsToWrite).toContain("/tags");
      expect(forward!.entryTags?.["1000"]).toEqual(["bulk-tag-0"]);
      expect(forward!.entryTags?.["1174"]).toEqual(["bulk-tag-84"]);
      expect(forward!.entryTags?.["1000"]).not.toContain("stale-manifest-tag-0");
      expect(forward!.entryTags?.["1174"]).not.toContain("stale-manifest-tag-174");
    } finally {
      f.close();
    }
  });

  test("embed scope with entry_embeds rows filters by embedType/embedKey and excludes draft and future entries", async () => {
    const futureIso = "2999-01-01T00:00:00.000Z";
    const f = createFixture({
      seedSql: `${RICH_SEED}
        INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, updated_at) VALUES
          (7, 'future-post', 'post', 'published', 1, 1, '${futureIso}', '${futureIso}');
        INSERT INTO entry_embeds (entry_id, embed_type, embed_key) VALUES
          (1, 'poll', 'p1'),
          (2, 'poll', 'p1'),
          (2, 'poll', 'p2'),
          (3, 'poll', 'other-p'),
          (3, 'video', 'p1'),
          (4, 'poll', 'p1'),
          (5, 'poll', 'p1'),
          (7, 'poll', 'p1');`,
      manifest: { epoch: 1, keys: ["index.html"], entryKeys: {} },
    });
    try {
      const specific = await prepareMirrorPlan(f.env, {
        scope: "embed",
        embedType: "poll",
        embedKey: "p1",
      });
      expect(specific).not.toBeNull();
      assertPlanInvariants(specific!);
      expect(specific!.pathsToWrite.slice().sort()).toEqual([
        "/about",
        "/post/alpha",
        "/post/beta",
        "/zh-cn/about",
        "/zh-cn/post/alpha",
        "/zh-cn/post/beta",
      ]);
      expect(specific!.keysToDelete).toEqual([]);
      expect(specific!.r2Cache).toEqual(DEFAULT_R2_CACHE_CONFIG);

      const allKeysForType = await prepareMirrorPlan(f.env, {
        scope: "embed",
        embedType: "poll",
      });
      expect(allKeysForType).not.toBeNull();
      assertPlanInvariants(allKeysForType!);
      expect(allKeysForType!.pathsToWrite.slice().sort()).toEqual([
        "/about",
        "/post/alpha",
        "/post/beta",
        "/post/gamma",
        "/zh-cn/about",
        "/zh-cn/post/alpha",
        "/zh-cn/post/beta",
        "/zh-cn/post/gamma",
      ]);

      const noType = await prepareMirrorPlan(f.env, { scope: "embed" });
      expect(noType).not.toBeNull();
      expect(noType!.pathsToWrite).toEqual([]);
    } finally {
      f.close();
    }
  });

  test("comment scope deduplicates entryIds, filters invalid IDs, and ignores non-published entries", async () => {
    const f = createFixture({
      seedSql: `${RICH_SEED}
        INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, updated_at) VALUES
          (7, 'future-comment-post', 'post', 'published', 1, 1, '2999-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z');`,
      manifest: {
        epoch: 1,
        keys: ["index.html", "post/alpha/index.html"],
        entryKeys: { "1": ["post/alpha/index.html"] },
      },
    });
    try {
      expect(
        await prepareMirrorPlan(f.env, { scope: "comment", entryIds: [0, -3, 1.25, -0.5] }),
      ).toBeNull();

      const plan = await prepareMirrorPlan(f.env, {
        scope: "comment",
        entryIds: [1, 1, 4, 4, 4, 1, 5, 7, 999, 0, -2],
      });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      expect(plan!.pathsToWrite.slice().sort()).toEqual([
        "/about",
        "/post/alpha",
        "/zh-cn/about",
        "/zh-cn/post/alpha",
      ]);
      expect(plan!.keysToDelete).toEqual([]);
      expect(plan!.baseKeys.sort()).toEqual(["index.html", "post/alpha/index.html"]);
      expect(plan!.entryKeys).toEqual({ "1": ["post/alpha/index.html"] });
      expect(plan!.r2Cache).toEqual(DEFAULT_R2_CACHE_CONFIG);
    } finally {
      f.close();
    }
  });

  test("moments scope deletes stale paginated keys while keeping page 1 and non-page keys", async () => {
    const f = createFixture({
      seedSql: `
        INSERT INTO moments (id, author_id, content_md, rendered_html, created_at) VALUES
          (101, 1, 'only-moment', '<p>only</p>', '2026-03-01T00:00:00.000Z');
      `,
      manifest: {
        epoch: 1,
        keys: [
          "index.html",
          "moments/index.html",
          "moments/page/2/index.html",
          "moments/page/3/index.html",
          "zh-cn/moments/index.html",
          "zh-cn/moments/page/2/index.html",
          "zh-cn/moments/page/3/index.html",
          "moments/special/index.html",
        ],
        entryKeys: {},
      },
    });
    try {
      const plan = await prepareMirrorPlan(f.env, { scope: "moments" });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      expect(plan!.pathsToWrite.slice().sort()).toEqual(["/moments", "/zh-cn/moments"]);
      expect(plan!.keysToDelete.slice().sort()).toEqual([
        "moments/page/2/index.html",
        "moments/page/3/index.html",
        "zh-cn/moments/page/2/index.html",
        "zh-cn/moments/page/3/index.html",
      ]);
      expect(plan!.baseKeys.slice().sort()).toEqual([
        "index.html",
        "moments/index.html",
        "moments/special/index.html",
        "zh-cn/moments/index.html",
      ]);
    } finally {
      f.close();
    }
  });

  test("full scope preserves prior pluginKeys and their R2 objects when plugin path loading fails", async () => {
    const collectSpy = spyOn(webHostMod, "collectPluginMirrorPaths").mockRejectedValue(
      new Error("plugin mirror collector unavailable"),
    );
    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    const f = createFixture({
      seedSql: RICH_SEED,
      manifest: {
        epoch: 1,
        keys: [
          "index.html",
          "circle/index.html",
          "circle/page/2/index.html",
          "stale-extra/index.html",
        ],
        entryKeys: {},
        pluginKeys: {
          "friend-circle": ["circle/index.html", "circle/page/2/index.html"],
        },
        hashes: { "index.html": "home-hash" },
      },
    });
    try {
      const plan = await prepareMirrorPlan(f.env, { scope: "full" });
      expect(plan).not.toBeNull();
      assertPlanInvariants(plan!);
      expect([...(plan!.pluginKeys?.["friend-circle"] ?? [])].sort()).toEqual([
        "circle/index.html",
        "circle/page/2/index.html",
      ]);
      expect(plan!.keysToDelete).toContain("stale-extra/index.html");
      expect(plan!.keysToDelete).not.toContain("circle/index.html");
      expect(plan!.keysToDelete).not.toContain("circle/page/2/index.html");
      expect(plan!.pathsToWrite).not.toContain("/circle");
    } finally {
      collectSpy.mockRestore();
      errSpy.mockRestore();
      f.close();
    }
  });

  test("r2Cache config parses valid JSON settings and falls back to default on invalid JSON", async () => {
    const manifest: MirrorManifest = {
      epoch: 1,
      keys: ["index.html"],
      entryKeys: { "1": ["post/alpha/index.html"] },
    };
    const rawConfig = {
      html: { policy: "public", maxAge: 120 },
      feeds: { policy: "no-store" },
      media: { policy: "revalidate", sMaxAge: 45 },
    };
    const expectedNormalized = normalizeR2CacheConfig(rawConfig);
    const valid = createFixture({
      seedSql: RICH_SEED,
      manifest,
    });
    try {
      valid.sqlite.exec(
        `INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES ('${SETTING_KEYS.R2_CACHE_CONFIG}', '${JSON.stringify(rawConfig)}', 1);`,
      );
      const entryPlan = await prepareMirrorPlan(valid.env, { scope: "entry", entryId: 1 });
      const fullPlan = await prepareMirrorPlan(valid.env, { scope: "full" });
      const depsPlan = await prepareMirrorPlan(valid.env, { scope: "deps", paths: ["/"] });
      for (const plan of [entryPlan, fullPlan, depsPlan]) {
        expect(plan).not.toBeNull();
        expect(plan!.r2Cache).toEqual(expectedNormalized);
      }
      expect(entryPlan!.r2Cache?.html).toEqual({ policy: "public", maxAge: 120 });
    } finally {
      valid.close();
    }

    const invalid = createFixture({
      seedSql: RICH_SEED,
      manifest,
    });
    try {
      invalid.sqlite.exec(
        `INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES ('${SETTING_KEYS.R2_CACHE_CONFIG}', '{"html": broken', 1);`,
      );
      const entryPlan = await prepareMirrorPlan(invalid.env, { scope: "entry", entryId: 1 });
      const fullPlan = await prepareMirrorPlan(invalid.env, { scope: "full" });
      const depsPlan = await prepareMirrorPlan(invalid.env, { scope: "deps", paths: ["/"] });
      for (const plan of [entryPlan, fullPlan, depsPlan]) {
        expect(plan).not.toBeNull();
        expect(plan!.r2Cache).toEqual(DEFAULT_R2_CACHE_CONFIG);
      }
    } finally {
      invalid.close();
    }
  });
});
