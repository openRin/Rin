import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { DEFAULT_R2_CACHE_CONFIG, normalizeR2CacheConfig } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { BUNDLED_MIGRATIONS } from "@openrin/db/migrations";
import type { RinEnv } from "@openrin/server";
import { PAGE_INPUT_DEPS_R2_KEY } from "@openrin/server/input-provenance";
import * as webHostMod from "@openrin/web-host";
import { BUNDLED_PLUGIN_MIGRATIONS } from "../../../../.rin/generated/plugin-migrations.ts";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { publicPathToR2Key } from "../mirror/paths.ts";
import { type PreparedMirrorPlan, prepareMirrorPlan } from "../mirror/plan.ts";
import { dispatchMirrorSyncChunked } from "../mirror/sync-chunked.ts";
import { MANIFEST_KEY, type MirrorManifest } from "../mirror/types.ts";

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
  bucketStore.set(PAGE_INPUT_DEPS_R2_KEY, JSON.stringify({ byPath: { "/": ["site:siteName"] } }));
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

  const db = createSqliteD1Mock(sqlite);
  const env = {
    DB: db,
    ...(opts.hasBucket === false ? {} : { SITE_BUCKET: bucket }),
  } as unknown as RinEnv;

  return { env, sqlite, bucketStore, close: () => sqlite.close() };
}

function assertPlanInvariants(plan: PreparedMirrorPlan): void {
  expect(new Set(plan.pathsToWrite).size).toBe(plan.pathsToWrite.length);
  expect(new Set(plan.keysToDelete).size).toBe(plan.keysToDelete.length);
  expect(new Set(plan.baseKeys).size).toBe(plan.baseKeys.length);

  const deleteSet = new Set(plan.keysToDelete);
  const plannedKeys = new Set(plan.pathsToWrite.map(publicPathToR2Key));
  expect(plannedKeys.size).toBe(plan.pathsToWrite.length);

  for (const k of plan.baseKeys) expect(deleteSet.has(k)).toBe(false);
  for (const keys of Object.values(plan.entryKeys ?? {})) {
    for (const k of keys) expect(deleteSet.has(k)).toBe(false);
  }
  for (const keys of Object.values(plan.pluginKeys ?? {})) {
    for (const k of keys) expect(deleteSet.has(k)).toBe(false);
  }
  for (const k of Object.keys(plan.prevHashes ?? {})) {
    expect(deleteSet.has(k)).toBe(false);
  }
  for (const k of plan.keysToDelete) expect(plannedKeys.has(k)).toBe(false);
}

function sortedPlanShape(plan: PreparedMirrorPlan) {
  return {
    scope: plan.scope,
    pathsToWrite: [...plan.pathsToWrite].sort(),
    keysToDelete: [...plan.keysToDelete].sort(),
    baseKeys: [...plan.baseKeys].sort(),
    entryKeys: Object.fromEntries(
      Object.entries(plan.entryKeys ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, [...v].sort()]),
    ),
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
  INSERT INTO entry_translations (entry_id, locale, title)
    SELECT id, 'en', slug FROM entries;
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
  test("returns null when mirror bucket is missing", async () => {
    const noBucket = createFixture({ hasBucket: false });
    try {
      expect(await prepareMirrorPlan(noBucket.env, { scope: "full" })).toBeNull();
    } finally {
      noBucket.close();
    }
  });

  test("full sync output is chunk-size invariant, omits entryTags, and satisfies core set invariants", async () => {
    const f1 = createFixture({
      seedSql: RICH_SEED,
      manifest: {
        epoch: 1,
        keys: ["index.html", "stale-page/index.html"],
        hashes: { "index.html": "h1", "stale-page/index.html": "h2" },
      },
    });
    const f2 = createFixture({
      seedSql: RICH_SEED,
      manifest: {
        epoch: 1,
        keys: ["index.html", "stale-page/index.html"],
        hashes: { "index.html": "h1", "stale-page/index.html": "h2" },
      },
    });
    try {
      const pDefault = await prepareMirrorPlan(f1.env, { scope: "full" });
      const pTiny = await prepareMirrorPlan(f2.env, { scope: "full" }, undefined, {
        entriesChunkSize: 1,
      });
      expect(pDefault).not.toBeNull();
      expect(pTiny).not.toBeNull();
      assertPlanInvariants(pDefault!);
      assertPlanInvariants(pTiny!);
      expect(sortedPlanShape(pTiny!)).toEqual(sortedPlanShape(pDefault!));
      expect(pDefault!.entryKeys?.["5"]).toBeUndefined();
      expect(pDefault!.entryKeys?.["6"]).toBeDefined();
      expect("entryTags" in pDefault!).toBe(false);
      expect(pDefault!.keysToDelete).toContain("stale-page/index.html");
      expect(pDefault!.prevHashes?.["stale-page/index.html"]).toBeUndefined();
      expect(pDefault!.prevHashes?.["index.html"]).toBe("h1");
      expect(pDefault!.baseKeys).toEqual([]);
      expect(pDefault!.pathsToWrite).toContain("/");
    } finally {
      f1.close();
      f2.close();
    }
  });

  test("deps scope reuses manifest fast path, canonicalizes paths, reconciles structuralTables, escalates on missing manifest, and skips uninitialized sites", async () => {
    const manifest: MirrorManifest = {
      epoch: 1,
      keys: ["index.html", "archive/index.html"],
      hashes: { "index.html": "abc" },
    };

    const fast = createFixture({ seedSql: RICH_SEED, manifest });
    try {
      const plan = await prepareMirrorPlan(fast.env, {
        scope: "deps",
        paths: ["/", "/about", "/about/", " /about ", "", "  "],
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
      const plan = await prepareMirrorPlan(missingManifest.env, { scope: "deps", paths: ["/"] });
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
      expect(plan?.scope).toBe("deps");
      expect(plan!.pathsToWrite).toContain("/");
      expect(plan!.pathsToWrite).not.toContain("/archive");
      expect(plan!.baseKeys).toEqual(["archive/index.html"]);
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

  test("disabling modules omits their paths and cleans up stale moments/friends keys in full sync", async () => {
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
        hashes: { "moments/index.html": "m1", "friends/index.html": "f1" },
      },
    });
    try {
      const full = await prepareMirrorPlan(f.env, { scope: "full" });
      expect(full).not.toBeNull();
      assertPlanInvariants(full!);
      expect(full!.pathsToWrite.some((p) => p.includes("/moments"))).toBe(false);
      expect(full!.pathsToWrite.some((p) => p.includes("/friends"))).toBe(false);
      expect(full!.pathsToWrite.some((p) => p.includes("/categories"))).toBe(false);
      expect(full!.pathsToWrite.some((p) => p.includes("/tags/"))).toBe(false);
      expect(full!.keysToDelete).toEqual(
        expect.arrayContaining([
          "moments/index.html",
          "moments/page/2/index.html",
          "zh-cn/moments/index.html",
          "friends/index.html",
          "zh-cn/friends/index.html",
        ]),
      );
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
      expect(plan!.entryKeys?.["1"]).toBeDefined();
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
    const manifest: MirrorManifest = { epoch: 1, keys: ["index.html"] };
    const rawConfig = {
      html: { policy: "public", maxAge: 120 },
      feeds: { policy: "no-store" },
      media: { policy: "revalidate", sMaxAge: 45 },
    };
    const expectedNormalized = normalizeR2CacheConfig(rawConfig);
    const valid = createFixture({ seedSql: RICH_SEED, manifest });
    try {
      valid.sqlite.exec(
        `INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES ('${SETTING_KEYS.R2_CACHE_CONFIG}', '${JSON.stringify(rawConfig)}', 1);`,
      );
      const fullPlan = await prepareMirrorPlan(valid.env, { scope: "full" });
      const depsPlan = await prepareMirrorPlan(valid.env, { scope: "deps", paths: ["/"] });
      for (const plan of [fullPlan, depsPlan]) {
        expect(plan).not.toBeNull();
        expect(plan!.r2Cache).toEqual(expectedNormalized);
      }
      expect(depsPlan!.r2Cache?.html).toEqual({ policy: "public", maxAge: 120 });
    } finally {
      valid.close();
    }

    const invalid = createFixture({ seedSql: RICH_SEED, manifest });
    try {
      invalid.sqlite.exec(
        `INSERT OR REPLACE INTO site_settings (key, value_json, is_public) VALUES ('${SETTING_KEYS.R2_CACHE_CONFIG}', '{"html": broken', 1);`,
      );
      const fullPlan = await prepareMirrorPlan(invalid.env, { scope: "full" });
      const depsPlan = await prepareMirrorPlan(invalid.env, { scope: "deps", paths: ["/"] });
      for (const plan of [fullPlan, depsPlan]) {
        expect(plan).not.toBeNull();
        expect(plan!.r2Cache).toEqual(DEFAULT_R2_CACHE_CONFIG);
      }
    } finally {
      invalid.close();
    }
  });
});

test("reconciliation targets existing archives and all localized ancestor pages without touching unrelated details", async () => {
  const f = createFixture({
    seedSql:
      RICH_SEED +
      `
    INSERT INTO categories (id, slug, name, parent_id) VALUES (2, 'child', 'Child', 1), (3,'other','Other',NULL);
    UPDATE entries SET category_id = 2 WHERE id IN (1,2,3);
  `,
  });
  const collect = spyOn(webHostMod, "collectPluginMirrorPaths").mockResolvedValue([]);
  try {
    const initial = (await prepareMirrorPlan(f.env, { scope: "full" }))!;
    const keys = initial.pathsToWrite.map(publicPathToR2Key);
    const bucket = f.env.SITE_BUCKET as R2Bucket;
    await bucket.put(
      MANIFEST_KEY,
      JSON.stringify({ epoch: initial.epoch, keys, entryKeys: initial.entryKeys }),
    );
    const plan = (await prepareMirrorPlan(f.env, {
      scope: "deps",
      structuralTables: ["entry_tags", "entries"],
      targets: ["entry:1"],
      paths: [],
    }))!;
    assertPlanInvariants(plan);
    for (const path of [
      "/tags/edge",
      "/tags/ts",
      "/categories/notes",
      "/categories/child",
      "/categories/notes/page/2",
      "/zh-cn/categories/child/page/2",
    ]) {
      expect(initial.pathsToWrite).toContain(path);
      expect(plan.pathsToWrite).toContain(path);
      expect(plan.baseKeys).not.toContain(publicPathToR2Key(path));
    }
    expect(plan.pathsToWrite).not.toContain("/categories/other");
    expect(plan.pathsToWrite).not.toContain("/post/beta");
    f.sqlite.exec("DELETE FROM entry_tags WHERE tag_id = 20");
    const removal = (await prepareMirrorPlan(f.env, {
      scope: "deps",
      structuralTables: ["entry_tags"],
      paths: [],
    }))!;
    expect(removal.pathsToWrite).toEqual([]);
    expect(removal.keysToDelete.sort()).toEqual([
      "tags/edge/index.html",
      "zh-cn/tags/edge/index.html",
    ]);
    assertPlanInvariants(removal);
  } finally {
    collect.mockRestore();
    f.close();
  }
});

test("equal-count swaps refresh destination archives and paginated ancestors", async () => {
  const f = createFixture({
    pageSize: 2,
    seedSql:
      RICH_SEED +
      `
      INSERT INTO categories (id,slug,name,parent_id) VALUES (2,'child','Child',1),(3,'other','Other',NULL);
      UPDATE entries SET category_id=2 WHERE id IN (1,2,3);
      DELETE FROM entry_tags WHERE entry_id=1 AND tag_id=20;
      INSERT INTO entry_tags(entry_id,tag_id) VALUES(2,20);
    `,
  });
  try {
    const initial = await prepareMirrorPlan(f.env, { scope: "full" });
    expect(initial!.pathsToWrite).toContain("/categories/notes/page/2");
    expect(initial!.pathsToWrite).toContain("/zh-cn/categories/child/page/2");
    const keys = initial!.pathsToWrite.map(publicPathToR2Key);
    f.bucketStore.set(
      MANIFEST_KEY,
      JSON.stringify({ epoch: 1, keys, entryKeys: initial!.entryKeys }),
    );
    f.sqlite.exec(`UPDATE entry_tags SET entry_id = 1 WHERE tag_id=20 AND entry_id=2;`);
    const swap = await prepareMirrorPlan(f.env, {
      scope: "deps",
      structuralTables: ["entry_tags"],
      targets: ["entry:1", "entry:2"],
      paths: ["/post/alpha"],
    });
    expect(swap!.pathsToWrite).toContain("/tags/edge");
    expect(swap!.pathsToWrite).toContain("/zh-cn/tags/edge");
    expect(swap!.pathsToWrite).not.toContain("/post/gamma");
    expect(swap!.pathsToWrite).not.toContain("/categories/other");
    expect(swap!.pathsToWrite).toContain("/categories/notes");
    expect(swap!.pathsToWrite).toContain("/categories/child/page/2");
    assertPlanInvariants(swap!);
    f.sqlite.exec("UPDATE entries SET category_id=3 WHERE id=1");
    const move = await prepareMirrorPlan(f.env, {
      scope: "deps",
      structuralTables: ["entries"],
      targets: ["entry:1"],
      paths: ["/categories/notes", "/categories/child"],
    });
    expect(move!.pathsToWrite).toContain("/categories/other");
    expect(move!.keysToDelete).toContain("categories/notes/page/2/index.html");
    expect(move!.keysToDelete).toContain("zh-cn/categories/child/page/2/index.html");
    assertPlanInvariants(move!);

    // A legacy manifest may know the URL but lack its entry mapping.
    const incomplete = { ...initial!.entryKeys };
    delete incomplete["1"];
    f.bucketStore.set(MANIFEST_KEY, JSON.stringify({ epoch: 1, keys, entryKeys: incomplete }));
    const inferred = await prepareMirrorPlan(f.env, {
      scope: "deps",
      structuralTables: ["entry_tags"],
      targets: ["entry:2"],
    });
    expect(inferred!.pathsToWrite).toContain("/tags/edge");
    expect(inferred!.pathsToWrite).toContain("/categories/other");
    expect(inferred!.pathsToWrite).toContain("/post/beta");
    expect(inferred!.pathsToWrite).not.toContain("/post/gamma");
  } finally {
    f.close();
  }
});

test("structural-only deletion finalizes removed keys, hashes and dependency rows with no renders", async () => {
  const f = createFixture({ seedSql: RICH_SEED });
  try {
    const initial = await prepareMirrorPlan(f.env, { scope: "full" });
    const keys = initial!.pathsToWrite.map(publicPathToR2Key);
    const key = "tags/edge/index.html";
    expect(keys).toContain(key);
    f.bucketStore.set(
      MANIFEST_KEY,
      JSON.stringify({ epoch: 1, keys, hashes: { [key]: "old" }, entryKeys: initial!.entryKeys }),
    );
    f.bucketStore.set(key, "old page");
    f.bucketStore.set(
      PAGE_INPUT_DEPS_R2_KEY,
      JSON.stringify({
        version: 1,
        byPath: { "/tags/edge": ["entry:1"], "/": ["entries:list"] },
      }),
    );
    f.sqlite.exec("DELETE FROM entry_tags WHERE tag_id=20 AND entry_id=1");
    const result = await dispatchMirrorSyncChunked(f.env, "https://example.com", {
      scope: "deps",
      structuralTables: ["entry_tags"],
      paths: [],
    });
    expect(result).toMatchObject({ total: 0, written: 0, deleted: 2, queued: false });
    expect(f.bucketStore.has(key)).toBe(false);
    const manifest = JSON.parse(f.bucketStore.get(MANIFEST_KEY)!);
    expect(manifest.keys).not.toContain(key);
    expect(manifest.hashes[key]).toBeUndefined();
    expect(JSON.parse(f.bucketStore.get(PAGE_INPUT_DEPS_R2_KEY)!).byPath).toEqual({
      "/": ["entries:list"],
    });
  } finally {
    f.close();
  }
});

test("empty manifests and malformed dependency indexes cannot seed incremental publication", async () => {
  const f = createFixture({ manifest: { epoch: 1, keys: [] } });
  try {
    const plan = () => prepareMirrorPlan(f.env, { scope: "deps", paths: ["/"] });
    expect((await plan())?.scope).toBe("full");
    f.bucketStore.set(MANIFEST_KEY, JSON.stringify({ epoch: 1, keys: ["index.html"] }));
    for (const raw of [
      "{",
      "{}",
      '{"byPath":{}}',
      '{"byPath":{"/":["entry:1"],"/bad":"broken"}}',
      '{"byPath":{"/":[42]}}',
    ]) {
      f.bucketStore.set(PAGE_INPUT_DEPS_R2_KEY, raw);
      expect(await plan()).toMatchObject({ scope: "full", resetDeps: true });
    }
    f.bucketStore.delete(PAGE_INPUT_DEPS_R2_KEY);
    expect((await plan())?.scope).toBe("full");
  } finally {
    f.close();
  }
});

test("strict locales add and remove only eligible home, tag and ancestor pagination", async () => {
  const f = createFixture({
    seedSql:
      RICH_SEED +
      `
    UPDATE site_settings SET value_json = json_set(value_json, '$.showUntranslatedInList', json('false'))
      WHERE key = '${SETTING_KEYS.I18N_CONFIG}';
    UPDATE entries SET category_id=1 WHERE id IN (1,2,3);
    INSERT INTO entry_translations (entry_id, locale, title) SELECT id, 'zh-CN', slug FROM entries WHERE id < 3;
  `,
  });
  try {
    const initial = (await prepareMirrorPlan(f.env, { scope: "full" }))!;
    const pages = ["/page/2", "/tags/ts/page/2", "/categories/notes/page/2"];
    const local = pages.map((page) => `/zh-cn${page}`);
    for (const page of pages) expect(initial.pathsToWrite).toContain(page);
    for (const page of local) expect(initial.pathsToWrite).not.toContain(page);
    const keys = initial.pathsToWrite.map(publicPathToR2Key);
    function save() {
      f.bucketStore.set(
        MANIFEST_KEY,
        JSON.stringify({ epoch: 1, keys, entryKeys: initial.entryKeys }),
      );
    }
    save();
    const plan = () =>
      prepareMirrorPlan(f.env, {
        scope: "deps",
        targets: ["entry:3", "entries:list"],
        paths: ["/post/gamma"],
      });
    f.sqlite.exec(
      "INSERT INTO entry_translations(entry_id,locale,title) VALUES(3,'zh-CN','Third')",
    );
    const add = (await plan())!;
    expect(add.scope).toBe("deps");
    for (const page of local) expect(add.pathsToWrite).toContain(page);
    keys.push(...local.map(publicPathToR2Key));
    save();
    f.sqlite.exec("DELETE FROM entry_translations WHERE locale='zh-CN' AND entry_id=3");
    expect((await plan())?.keysToDelete.sort()).toEqual(local.map(publicPathToR2Key).sort());
  } finally {
    f.close();
  }
});

test("publishing, deleting, and listing an unlisted post updates only the expected pages", async () => {
  const f = createFixture({
    seedSql:
      RICH_SEED +
      `
      DELETE FROM entries WHERE id = 6;
      DELETE FROM entry_tags WHERE entry_id = 6;
      UPDATE entries SET category_id = 1 WHERE id IN (1, 2, 3);
    `,
  });
  const collect = spyOn(webHostMod, "collectPluginMirrorPaths").mockResolvedValue([]);
  try {
    const initial = (await prepareMirrorPlan(f.env, { scope: "full" }))!;
    const keys = initial.pathsToWrite.map(publicPathToR2Key);
    f.bucketStore.set(
      MANIFEST_KEY,
      JSON.stringify({ epoch: 1, keys, entryKeys: initial.entryKeys }),
    );

    // Publish a new unlisted post with tag and category
    f.sqlite.exec(`
      INSERT INTO entries (id, slug, type, status, listed, category_id, author_id, published_at, updated_at)
      VALUES (6, 'unlisted-post', 'post', 'published', 0, 1, 1, '2026-01-06T00:00:00.000Z', '2026-01-06T00:00:00.000Z');
      INSERT INTO entry_translations (entry_id, locale, title) VALUES (6, 'en', 'unlisted-post');
      INSERT INTO entry_tags (entry_id, tag_id) VALUES (6, 20);
    `);

    for (const hint of [
      { scope: "deps" as const, structuralTables: ["entries"], targets: ["entry:6"], paths: [] },
      { scope: "deps" as const, structuralTables: ["entries"], paths: [] },
    ]) {
      const pubPlan = (await prepareMirrorPlan(f.env, hint))!;
      assertPlanInvariants(pubPlan);
      expect([...pubPlan.pathsToWrite].sort()).toEqual([
        "/post/unlisted-post",
        "/zh-cn/post/unlisted-post",
      ]);
      expect(pubPlan.keysToDelete).toEqual([]);
      for (const forbidden of [
        "/",
        "/page/2",
        "/archive",
        "/rss.xml",
        "/atom.xml",
        "/feed.json",
        "/sitemap.xml",
        "/tags",
        "/tags/edge",
        "/categories",
        "/categories/notes",
        "/zh-cn",
        "/zh-cn/archive",
        "/zh-cn/rss.xml",
        "/zh-cn/tags/edge",
        "/zh-cn/categories/notes",
      ]) {
        expect(pubPlan.pathsToWrite).not.toContain(forbidden);
      }
    }

    // Record the published unlisted post in the manifest
    const withUnlistedKeys = [
      ...keys,
      publicPathToR2Key("/post/unlisted-post"),
      publicPathToR2Key("/zh-cn/post/unlisted-post"),
    ];
    const withUnlistedEntryKeys = {
      ...initial.entryKeys,
      "6": [
        publicPathToR2Key("/post/unlisted-post"),
        publicPathToR2Key("/zh-cn/post/unlisted-post"),
      ],
    };
    f.bucketStore.set(
      MANIFEST_KEY,
      JSON.stringify({ epoch: 2, keys: withUnlistedKeys, entryKeys: withUnlistedEntryKeys }),
    );

    // Transition unlisted -> listed refreshes home, archive, RSS, tags, and categories
    f.sqlite.exec("UPDATE entries SET listed = 1 WHERE id = 6");
    const listPlan = (await prepareMirrorPlan(f.env, {
      scope: "deps",
      structuralTables: ["entries"],
      targets: ["entry:6", "entries:list"],
      paths: ["/post/unlisted-post", "/zh-cn/post/unlisted-post"],
    }))!;
    assertPlanInvariants(listPlan);
    for (const required of [
      "/post/unlisted-post",
      "/zh-cn/post/unlisted-post",
      "/tags/edge",
      "/categories/notes",
    ]) {
      expect(listPlan.pathsToWrite).toContain(required);
    }

    // Revert to unlisted and delete it -> removes only the unlisted entry's keys
    f.sqlite.exec("DELETE FROM entry_tags WHERE entry_id = 6; DELETE FROM entries WHERE id = 6;");
    const delPlan = (await prepareMirrorPlan(f.env, {
      scope: "deps",
      structuralTables: ["entries"],
      targets: ["entry:6"],
      paths: ["/post/unlisted-post", "/zh-cn/post/unlisted-post"],
    }))!;
    assertPlanInvariants(delPlan);
    expect(delPlan.pathsToWrite).toEqual([]);
    expect([...delPlan.keysToDelete].sort()).toEqual([
      "post/unlisted-post/index.html",
      "zh-cn/post/unlisted-post/index.html",
    ]);
  } finally {
    collect.mockRestore();
    f.close();
  }
});
