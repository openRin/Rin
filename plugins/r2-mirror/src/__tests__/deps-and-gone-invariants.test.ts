import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fastReaderMod from "@openrin/blog-core/fast-reader";
import { DEFAULT_R2_CACHE_CONFIG, type PublicSiteConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import * as inputProvenanceMod from "@openrin/server/input-provenance";
import * as webHostMod from "@openrin/web-host";
import {
  buildCorePaths,
  FEED_OR_META_PATH_RE,
  normalizeMirrorPath,
  publicPathToR2Key,
  r2KeyToPublicPath,
} from "../mirror/paths.ts";
import { chunkValues, type PreparedMirrorPlan, prepareMirrorPlan } from "../mirror/plan.ts";
import { computeMirrorContentHash, renderPathToR2Detailed } from "../mirror/render.ts";
import { clearMirrorDirty, readMirrorManifest, resolveMirrorDb } from "../mirror/storage.ts";
import { finalizeSmallMirrorPlan, mergeMirrorKeys } from "../mirror/sync-chunked-finalize.ts";
import {
  MANIFEST_KEY,
  MIRROR_DIRTY_KEY,
  type MirrorJobPlan,
  mirrorJobChunkKey,
  mirrorJobFinalizeLockKey,
  mirrorJobPlanKey,
} from "../mirror/types.ts";
import {
  dispatchMirrorSyncChunked,
  processMirrorFinalize,
  processMirrorRenderBatch,
  syncMirrorFull,
  syncMirrorMutation,
} from "../server/mirror.ts";

const DEPS_KEY = "_rin_mirror_deps.json";
const validDeps = JSON.stringify({ byPath: { "/": ["site:siteName"] } });
const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function createMemoryR2(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const deleteCalls: string[] = [];
  const putCalls: string[] = [];
  const bucket = {
    async get(key: string) {
      const value = store.get(key);
      if (value === undefined) return null;
      return {
        text: async () => value,
        json: async () => JSON.parse(value),
        etag: "etag-1",
      };
    },
    async put(key: string, value: string | Uint8Array) {
      putCalls.push(key);
      store.set(key, typeof value === "string" ? value : new TextDecoder().decode(value));
      return { key, etag: "etag-1" };
    },
    async delete(key: string | string[]) {
      for (const k of Array.isArray(key) ? key : [key]) {
        deleteCalls.push(k);
        store.delete(k);
      }
    },
    async head(key: string) {
      return store.has(key) ? { key, etag: "etag-1" } : null;
    },
    async list(opts?: { prefix?: string }) {
      const prefix = opts?.prefix ?? "";
      const objects = [...store.keys()]
        .filter((k) => k.startsWith(prefix))
        .sort()
        .map((key) => ({ key }));
      return { objects, truncated: false, delimitedPrefixes: [] };
    },
  } as unknown as R2Bucket;
  return { bucket, store, deleteCalls, putCalls };
}

function makeFakeSite(overrides: Partial<PublicSiteConfig> = {}): PublicSiteConfig {
  return {
    initialized: true,
    cacheEpoch: 4,
    pageSize: 10,
    i18n: { defaultLocale: "en", enabledLocales: ["en"] },
    modules: { tags: true, categories: false, moments: false, friends: false },
    ...overrides,
  } as unknown as PublicSiteConfig;
}

function createJobTrackingDb() {
  const jobUpdates: Array<{ sql: string; args: unknown[] }> = [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      return {
        _sql: sql,
        _args: () => args,
        bind(...values: unknown[]) {
          args = values;
          return this;
        },
        async first() {
          if (sql.includes("FROM background_jobs")) {
            return { id: "job-1", status: "running", generation: 1, meta_json: "{}" };
          }
          if (sql.includes("FROM site_settings")) {
            return { value_json: JSON.stringify(DEFAULT_R2_CACHE_CONFIG) };
          }
          return null;
        },
        async all() {
          if (sql.includes("FROM site_settings")) {
            return {
              results: [
                {
                  key: "r2.cache_config",
                  value_json: JSON.stringify(DEFAULT_R2_CACHE_CONFIG),
                },
              ],
            };
          }
          return { results: [] };
        },
        async run() {
          jobUpdates.push({ sql, args });
          return { success: true, meta: { changes: 1 } };
        },
      };
    },
    async batch(stmts: Array<{ _sql: string; _args: () => unknown[] }>) {
      return stmts.map(() => ({ results: [] }));
    },
  } as unknown as D1Database;
  return { db, jobUpdates };
}

describe("Track 1 invariants: deps, 404/410 gone cleanup, slim manifest & concurrency", () => {
  test("normalizeMirrorPath and r2KeyToPublicPath canonicalize paths cleanly", () => {
    expect(normalizeMirrorPath(" /post/a/ ")).toBe("/post/a");
    expect(normalizeMirrorPath("/post/a")).toBe("/post/a");
    expect(normalizeMirrorPath("post/a")).toBe("/post/a");
    expect(normalizeMirrorPath("/")).toBe("/");
    expect(normalizeMirrorPath("   ")).toBe("");
    expect(normalizeMirrorPath("///")).toBe("/");
    expect(r2KeyToPublicPath("index.html")).toBe("/");
    expect(r2KeyToPublicPath("post/a/index.html")).toBe("/post/a");
    expect(r2KeyToPublicPath("rss.xml")).toBe("/rss.xml");
  });

  test("deps planning canonicalizes and deduplicates paths by R2 key", async () => {
    const siteSpy = spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(makeFakeSite());
    spies.push(siteSpy);
    const { bucket } = createMemoryR2({
      [DEPS_KEY]: validDeps,
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 4,
        keys: ["index.html", "post/a/index.html"],
      }),
    });
    const { db } = createJobTrackingDb();
    const env = { DB: db, SITE_BUCKET: bucket } as unknown as RinEnv;

    const plan = await prepareMirrorPlan(env, {
      scope: "deps",
      paths: ["/post/a", "/post/a/", " /post/a ", "post/a", "/", "///", "  "],
    });
    expect(plan).not.toBeNull();
    expect(plan!.scope).toBe("deps");
    expect(plan!.pathsToWrite).toEqual(["/post/a", "/"]);
  });

  test("deps planning fetches manifest, site, and r2Cache concurrently in 1 round-trip", async () => {
    let manifestStarted = false;
    let siteStarted = false;
    let cacheStarted = false;
    let releaseManifest!: () => void;
    let releaseSite!: () => void;
    let releaseCache!: () => void;

    const manifestGate = new Promise<void>((resolve) => {
      releaseManifest = resolve;
    });
    const siteGate = new Promise<void>((resolve) => {
      releaseSite = resolve;
    });
    const cacheGate = new Promise<void>((resolve) => {
      releaseCache = resolve;
    });

    const siteSpy = spyOn(fastReaderMod, "fetchSiteContextFast").mockImplementation(async () => {
      siteStarted = true;
      await siteGate;
      return makeFakeSite();
    });
    spies.push(siteSpy);

    const bucket = {
      async get(key: string) {
        if (key === DEPS_KEY) return { text: async () => validDeps };
        if (key === MANIFEST_KEY) {
          manifestStarted = true;
          await manifestGate;
          return { text: async () => JSON.stringify({ epoch: 4, keys: ["post/a/index.html"] }) };
        }
        return null;
      },
      async put() {},
      async delete() {},
    } as unknown as R2Bucket;

    const db = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first() {
            if (sql.includes("r2.cache") || sql.includes("site_settings")) {
              cacheStarted = true;
              await cacheGate;
              return { value_json: JSON.stringify(DEFAULT_R2_CACHE_CONFIG) };
            }
            return null;
          },
          async all() {
            if (sql.includes("site_settings")) {
              cacheStarted = true;
              await cacheGate;
              return { results: [] };
            }
            return { results: [] };
          },
        };
      },
      async batch() {
        return [];
      },
    } as unknown as D1Database;

    const planPromise = prepareMirrorPlan({ DB: db, SITE_BUCKET: bucket } as unknown as RinEnv, {
      scope: "deps",
      paths: ["/post/a"],
    });

    // Give microtasks a turn so all concurrent starts fire before any gate resolves.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(manifestStarted).toBe(true);
    expect(siteStarted).toBe(true);
    expect(cacheStarted).toBe(true);

    releaseManifest();
    releaseSite();
    releaseCache();
    const plan = await planPromise;
    expect(plan?.scope).toBe("deps");
    expect(plan?.pathsToWrite).toEqual(["/post/a"]);
  });

  test("readMirrorManifest tolerates legacy manifests and new slim manifests without entryKeys/entryTags", async () => {
    const { bucket } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 2,
        keys: ["index.html", "post/legacy/index.html"],
        entryKeys: { "1": ["post/legacy/index.html"] },
        entryTags: { "1": ["ts"] },
        pluginKeys: { demo: ["demo/index.html"] },
      }),
    });
    const legacy = await readMirrorManifest(bucket);
    expect(legacy?.epoch).toBe(2);
    expect(legacy?.keys).toEqual(["index.html", "post/legacy/index.html"]);
    expect(legacy?.pluginKeys).toEqual({ demo: ["demo/index.html"] });
    expect("entryTags" in (legacy ?? {})).toBe(false);

    const { bucket: slimBucket } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 3,
        keys: ["index.html"],
      }),
    });
    const slim = await readMirrorManifest(slimBucket);
    expect(slim?.epoch).toBe(3);
    expect(slim?.keys).toEqual(["index.html"]);
    expect("entryTags" in (slim ?? {})).toBe(false);
  });

  test("full sync runs zero entry_tags full-scan queries", async () => {
    const seenSql: string[] = [];
    const mockDb = {
      prepare(sql: string) {
        seenSql.push(sql);
        return {
          _sql: sql,
          bind() {
            return this;
          },
          async first() {
            return null;
          },
          async all() {
            if (sql.includes("FROM site_settings")) {
              return {
                results: [
                  {
                    key: "i18n.config",
                    value_json: JSON.stringify({ defaultLocale: "en", enabledLocales: ["en"] }),
                  },
                  { key: "modules.states", value_json: JSON.stringify({ tags: true }) },
                ],
              };
            }
            if (sql.includes("FROM entries")) {
              return {
                results: [
                  {
                    id: 1,
                    slug: "alpha",
                    type: "post",
                    listed: 1,
                    published_at: "2026-01-01T00:00:00.000Z",
                    updated_at: "2026-01-01T00:00:00.000Z",
                  },
                ],
              };
            }
            return { results: [] };
          },
        };
      },
      async batch(stmts: Array<{ _sql: string }>) {
        return stmts.map((stmt) => {
          if (stmt._sql.includes("FROM site_settings")) {
            return {
              results: [
                {
                  key: "i18n.config",
                  value_json: JSON.stringify({ defaultLocale: "en", enabledLocales: ["en"] }),
                },
                { key: "modules.states", value_json: JSON.stringify({ tags: true }) },
              ],
            };
          }
          if (stmt._sql.includes("FROM tags")) {
            return { results: [{ slug: "ts", cnt: 1 }] };
          }
          if (stmt._sql.includes("FROM entries")) {
            return {
              results: [
                {
                  id: 1,
                  slug: "alpha",
                  type: "post",
                  listed: 1,
                  published_at: "2026-01-01T00:00:00.000Z",
                  updated_at: "2026-01-01T00:00:00.000Z",
                },
              ],
            };
          }
          return { results: [] };
        });
      },
    } as unknown as D1Database;

    const { bucket } = createMemoryR2();
    const plan = await prepareMirrorPlan({ DB: mockDb, SITE_BUCKET: bucket } as unknown as RinEnv, {
      scope: "full",
    });
    expect(plan).not.toBeNull();
    expect(seenSql.some((s) => /SELECT\s+et\.entry_id,\s*et\.tag_id/i.test(s))).toBe(false);
    expect("entryTags" in plan!).toBe(false);
  });

  test("mergeMirrorKeys explicitly removes keysToDelete even when present in baseKeys", () => {
    const merged = mergeMirrorKeys(
      ["index.html", "post/gone/index.html", "post/keep/index.html"],
      ["index.html"],
      [],
      [],
      ["index.html", "post/gone/index.html", "post/keep/index.html"],
      ["post/gone/index.html"],
    );
    expect(merged).toEqual(["index.html", "post/keep/index.html"]);
  });

  test("deps 404 and 410 return status=gone, delete from R2/manifest/hashes/deps, purge edge cache, and complete job", async () => {
    const siteSpy = spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(makeFakeSite());
    const purgedUrls: string[] = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { files?: string[] };
      if (body.files) purgedUrls.push(...body.files);
      return new Response("{}", { status: 200 });
    }) as typeof fetch);

    let canceledCount = 0;
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(async (req) => {
      const path = new URL(req.url).pathname;
      const status = path === "/post/deleted-404" ? 404 : path === "/post/deleted-410" ? 410 : 200;
      if (status !== 200) {
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode("gone"));
            },
            cancel() {
              canceledCount += 1;
            },
          }),
          { status },
        );
      }
      return new Response("<html>live</html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    });
    spies.push(siteSpy, fetchSpy, ssrSpy);

    const { bucket, store, deleteCalls } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 4,
        keys: [
          "index.html",
          "post/deleted-404/index.html",
          "post/deleted-410/index.html",
          "post/live/index.html",
        ],
        hashes: {
          "index.html": "h-home",
          "post/deleted-404/index.html": "h-404",
          "post/deleted-410/index.html": "h-410",
          "post/live/index.html": "h-live",
        },
      }),
      "post/deleted-404/index.html": "<html>old-404</html>",
      "post/deleted-410/index.html": "<html>old-410</html>",
      [DEPS_KEY]: JSON.stringify({
        version: 1,
        byTag: { "entry:1": ["/post/deleted-404", "/post/live"], "entry:2": ["/post/deleted-410"] },
        byPath: {
          "/post/deleted-404": ["entry:1"],
          "/post/deleted-410": ["entry:2"],
          "/post/live": ["entry:1"],
        },
      }),
    });

    const { db, jobUpdates } = createJobTrackingDb();
    const env = {
      DB: db,
      SITE_BUCKET: bucket,
      CF_ZONE_ID: "zone-1",
      CF_API_TOKEN: "tok-1",
    } as unknown as RinEnv;

    const gone404 = await renderPathToR2Detailed(
      bucket,
      env,
      "https://blog.example",
      "/post/deleted-404",
      undefined,
      DEFAULT_R2_CACHE_CONFIG,
    );
    expect(gone404.status).toBe("gone");
    expect(gone404.httpStatus).toBe(404);
    expect(canceledCount).toBe(1);

    const res = await dispatchMirrorSyncChunked(
      env,
      "https://blog.example",
      { scope: "deps", paths: ["/post/deleted-404", "/post/deleted-410", "/post/live"] },
      { taskJobId: "job-1", taskGeneration: 1 },
    );
    expect(res.queued).toBe(false);
    expect(res.deleted).toBe(2);
    expect(res.failed).toBeUndefined();
    expect(deleteCalls).toContain("post/deleted-404/index.html");
    expect(deleteCalls).toContain("post/deleted-410/index.html");
    expect(store.has("post/deleted-404/index.html")).toBe(false);
    expect(store.has("post/deleted-410/index.html")).toBe(false);

    const manifest = JSON.parse(store.get(MANIFEST_KEY)!) as {
      keys: string[];
      hashes?: Record<string, string>;
      entryTags?: unknown;
    };
    expect(manifest.keys).toEqual(["index.html", "post/live/index.html"]);
    expect(manifest.hashes?.["post/deleted-404/index.html"]).toBeUndefined();
    expect(manifest.hashes?.["post/deleted-410/index.html"]).toBeUndefined();
    expect(manifest.entryTags).toBeUndefined();

    const deps = JSON.parse(store.get(DEPS_KEY)!) as { byPath?: Record<string, string[]> };
    expect(deps.byPath?.["/post/deleted-404"]).toBeUndefined();
    expect(deps.byPath?.["/post/deleted-410"]).toBeUndefined();

    expect(purgedUrls).toContain("https://blog.example/post/deleted-404");
    expect(purgedUrls).toContain("https://blog.example/post/deleted-410");

    const finishCall = jobUpdates.find((u) => u.sql.includes("status = ?"));
    expect(finishCall).toBeDefined();
    expect(finishCall!.args[0]).toBe("completed");
  });

  test("deps 500, 503, and thrown errors stay failed, preserve R2 object & manifest key, and mark job failed", async () => {
    const siteSpy = spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(makeFakeSite());
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/post/e500") return new Response("boom", { status: 500 });
      if (path === "/post/e503") return new Response("busy", { status: 503 });
      throw new Error("network crash");
    });
    spies.push(siteSpy, ssrSpy);

    const { bucket, store } = createMemoryR2({
      [DEPS_KEY]: validDeps,
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 4,
        keys: ["post/e500/index.html", "post/e503/index.html", "post/ethrow/index.html"],
        hashes: {
          "post/e500/index.html": "h-500",
          "post/e503/index.html": "h-503",
          "post/ethrow/index.html": "h-throw",
        },
      }),
      "post/e500/index.html": "<html>keep-500</html>",
      "post/e503/index.html": "<html>keep-503</html>",
      "post/ethrow/index.html": "<html>keep-throw</html>",
    });

    const { db, jobUpdates } = createJobTrackingDb();
    const env = { DB: db, SITE_BUCKET: bucket } as unknown as RinEnv;

    const res = await dispatchMirrorSyncChunked(
      env,
      "https://blog.example",
      { scope: "deps", paths: ["/post/e500", "/post/e503", "/post/ethrow"] },
      { taskJobId: "job-1", taskGeneration: 1 },
    );
    expect(res.failed).toBe(3);
    expect(res.deleted).toBe(0);
    expect(store.get("post/e500/index.html")).toBe("<html>keep-500</html>");
    expect(store.get("post/e503/index.html")).toBe("<html>keep-503</html>");
    expect(store.get("post/ethrow/index.html")).toBe("<html>keep-throw</html>");

    const manifest = JSON.parse(store.get(MANIFEST_KEY)!) as { keys: string[] };
    expect(manifest.keys).toEqual([
      "post/e500/index.html",
      "post/e503/index.html",
      "post/ethrow/index.html",
    ]);

    const finishCall = jobUpdates.find((u) => u.sql.includes("status = ?"));
    expect(finishCall?.args[0]).toBe("failed");
  });

  test("chunked parallel deps and full propagate goneKeys across receipts and tolerate missing goneKeys", async () => {
    const fetchSiteSpy = spyOn(webHostMod, "fetchSiteContextWithConfig").mockResolvedValue(
      makeFakeSite(),
    );
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/post/gone-in-chunk") return new Response("missing", { status: 404 });
      return new Response("<html>ok</html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    });
    spies.push(fetchSiteSpy, ssrSpy);

    const { bucket, store } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 4,
        keys: ["post/gone-in-chunk/index.html", "post/alive/index.html"],
        hashes: { "post/gone-in-chunk/index.html": "h-old" },
      }),
      "post/gone-in-chunk/index.html": "<html>stale</html>",
      [mirrorJobPlanKey("chunk-job")]: JSON.stringify({
        jobId: "chunk-job",
        scope: "deps",
        startedAt: "2026-01-01T00:00:00.000Z",
        epoch: 4,
        pathsToWrite: ["/post/gone-in-chunk", "/post/alive"],
        keysToDelete: [],
        writtenKeys: [],
        baseKeys: ["post/gone-in-chunk/index.html", "post/alive/index.html"],
        entryKeys: {},
        totalChunks: 2,
        totalPaths: 2,
      }),
      // Legacy receipt without goneKeys (rolling-deploy compatibility)
      [mirrorJobChunkKey("chunk-job", 0)]: JSON.stringify({
        chunkIndex: 0,
        writtenKeys: ["post/alive/index.html"],
        processed: 1,
      }),
    });

    const { db } = createJobTrackingDb();
    const env = { DB: db, SITE_BUCKET: bucket } as unknown as RinEnv;

    await processMirrorRenderBatch(env, {
      jobId: "chunk-job",
      origin: "https://blog.example",
      chunkIndex: 1,
      totalChunks: 2,
      paths: ["/post/gone-in-chunk"],
      totalPaths: 2,
    });
    await processMirrorFinalize(env, {
      jobId: "chunk-job",
      origin: "https://blog.example",
    });

    expect(store.has("post/gone-in-chunk/index.html")).toBe(false);
    const manifest = JSON.parse(store.get(MANIFEST_KEY)!) as {
      keys: string[];
      hashes?: Record<string, string>;
    };
    expect(manifest.keys).toEqual(["post/alive/index.html"]);
    expect(manifest.hashes?.["post/gone-in-chunk/index.html"]).toBeUndefined();
  });

  test("public barrel syncMirrorMutation and syncMirrorFull use unified gone/failed handling", async () => {
    const siteSpy = spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(makeFakeSite());
    const sameHash = await computeMirrorContentHash(
      "text/html; charset=utf-8",
      "no-cache, max-age=0, must-revalidate",
      new TextEncoder().encode("<html>same</html>"),
    );
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/post/vanished") return new Response("gone", { status: 410 });
      if (path === "/archive") return new Response("err", { status: 500 });
      return new Response("<html>same</html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    });
    const metaSpy = spyOn(webHostMod, "handleMetaRequest").mockImplementation(
      async () =>
        new Response("<xml/>", {
          status: 200,
          headers: { "Content-Type": "application/xml; charset=utf-8" },
        }),
    );
    spies.push(siteSpy, ssrSpy, metaSpy);

    const { bucket, store } = createMemoryR2({
      [DEPS_KEY]: validDeps,
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 4,
        keys: [publicPathToR2Key("/"), publicPathToR2Key("/post/vanished")],
        hashes: {
          [publicPathToR2Key("/")]: sameHash,
          [publicPathToR2Key("/post/vanished")]: "h-vanished",
        },
      }),
      "post/vanished/index.html": "<html>old</html>",
    });
    const { db } = createJobTrackingDb();
    const env = { DB: db, SITE_BUCKET: bucket } as unknown as RinEnv;

    bucket.head = (async (key: string) =>
      key === "index.html" ? { customMetadata: { mirrorHash: sameHash } } : null) as never;
    const mut = await syncMirrorMutation(env, "https://blog.example", {
      scope: "deps",
      paths: ["/post/vanished", "/"],
    });
    expect(mut.deleted).toBe(1);
    expect(mut.failed).toBeUndefined();
    expect(mut.unchanged).toBe(1);
    expect(store.has("post/vanished/index.html")).toBe(false);

    const full = await syncMirrorFull(env, "https://blog.example");
    expect(full.scope).toBe("full");
    expect(full.failed).toBeGreaterThanOrEqual(1);
    expect(full.unchanged).toBeGreaterThanOrEqual(1);
  });
});

describe("Track 1 edge-case invariants: paths, markers, finalize & helpers", () => {
  test("buildCorePaths handles modules.tags undefined/false/true and uppercase locale zh-CN", () => {
    const disabled = buildCorePaths(["zh-CN", "en"], "en", 25, 10, { tags: false } as never);
    expect(disabled).not.toContain("/tags");
    expect(disabled).not.toContain("/zh-cn/tags");
    expect(disabled).toEqual(
      expect.arrayContaining([
        "/",
        "/page/2",
        "/page/3",
        "/archive",
        "/zh-cn",
        "/zh-cn/page/2",
        "/zh-cn/page/3",
        "/zh-cn/archive",
        "/rss.xml",
        "/zh-cn/rss.xml",
        "/atom.xml",
        "/feed.json",
        "/sitemap.xml",
        "/sitemap.xsl",
        "/robots.txt",
      ]),
    );
    expect(disabled.some((p) => p.startsWith("/zh-CN"))).toBe(false);
    for (const tags of [undefined, true] as const) {
      const enabled = buildCorePaths(["zh-CN", "en"], "en", 0, 10, { tags } as never);
      expect(enabled).toContain("/tags");
      expect(enabled).toContain("/zh-cn/tags");
      expect(enabled.filter((p) => p === "/sitemap.xml")).toHaveLength(1);
    }
    expect(buildCorePaths(["en"], "en", 1, 10, {} as never)).not.toContain("/page/2");
  });

  test("FEED_OR_META_PATH_RE is anchored, case-insensitive, and drives publicPathToR2Key", () => {
    const matching = [
      "/rss.xml",
      "/zh-cn/feed.json",
      "/robots.txt",
      "/sitemap.xsl",
      "/sitemap.xml",
      "/atom.xml",
      "/zh-CN/rss.xml",
      "/RSS.XML",
    ];
    for (const p of matching) expect(FEED_OR_META_PATH_RE.test(p)).toBe(true);
    const nonMatching = [
      "/post/rss.xml",
      "/post/feed.json.bak",
      "/rss.xml/",
      "/rss.xml?x=1",
      "/sitemap",
      "/",
    ];
    for (const p of nonMatching) expect(FEED_OR_META_PATH_RE.test(p)).toBe(false);
    expect(publicPathToR2Key("/rss.xml")).toBe("rss.xml");
    expect(publicPathToR2Key("/zh-cn/feed.json")).toBe("zh-cn/feed.json");
    expect(publicPathToR2Key("/post/rss.xml")).toBe("post/rss.xml/index.html");
    expect(publicPathToR2Key("/robots.txt")).toBe("robots.txt");
    expect(publicPathToR2Key("sitemap.xsl")).toBe("sitemap.xsl");
  });

  test("clearMirrorDirty handles malformed JSON, newer/older markers, read errors, and missing startedAt", async () => {
    const startedAt = "2026-01-01T00:00:00.000Z";
    const malformed = createMemoryR2({ [MIRROR_DIRTY_KEY]: "{broken json" });
    await clearMirrorDirty(malformed.bucket, startedAt);
    expect(malformed.store.has(MIRROR_DIRTY_KEY)).toBe(false);

    const unreadable = createMemoryR2({
      [MIRROR_DIRTY_KEY]: JSON.stringify({ dirty: true, updatedAt: "2026-01-01T00:00:01.000Z" }),
    });
    const origGet = unreadable.bucket.get;
    unreadable.bucket.get = async () => {
      throw new Error("R2 transient read error");
    };
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    spies.push(warnSpy);
    await clearMirrorDirty(unreadable.bucket, startedAt);
    expect(unreadable.store.has(MIRROR_DIRTY_KEY)).toBe(true);
    unreadable.bucket.get = origGet;

    const newer = createMemoryR2({
      [MIRROR_DIRTY_KEY]: JSON.stringify({ dirty: true, updatedAt: "2026-01-01T00:00:01.000Z" }),
    });
    await clearMirrorDirty(newer.bucket, startedAt);
    expect(newer.store.has(MIRROR_DIRTY_KEY)).toBe(true);

    const equal = createMemoryR2({
      [MIRROR_DIRTY_KEY]: JSON.stringify({ dirty: true, updatedAt: startedAt }),
    });
    await clearMirrorDirty(equal.bucket, startedAt);
    expect(equal.store.has(MIRROR_DIRTY_KEY)).toBe(false);

    const older = createMemoryR2({
      [MIRROR_DIRTY_KEY]: JSON.stringify({ dirty: true, updatedAt: "2025-12-31T23:59:59.999Z" }),
    });
    await clearMirrorDirty(older.bucket, startedAt);
    expect(older.store.has(MIRROR_DIRTY_KEY)).toBe(false);

    const nonDate = createMemoryR2({
      [MIRROR_DIRTY_KEY]: JSON.stringify({ dirty: true, updatedAt: "not-a-date" }),
    });
    await clearMirrorDirty(nonDate.bucket, startedAt);
    expect(nonDate.store.has(MIRROR_DIRTY_KEY)).toBe(false);

    const missingMarker = createMemoryR2();
    await clearMirrorDirty(missingMarker.bucket, startedAt);
    expect(missingMarker.store.size).toBe(0);
  });

  test("readMirrorManifest handles non-array keys, corrupt JSON, legacy/slim shapes, and R2 errors", async () => {
    for (const raw of [
      "{bad",
      JSON.stringify(null),
      JSON.stringify({ epoch: 1 }),
      JSON.stringify({ epoch: 1, keys: "index.html" }),
      JSON.stringify({ epoch: 1, keys: null }),
    ]) {
      const { bucket } = createMemoryR2({ [MANIFEST_KEY]: raw });
      expect(await readMirrorManifest(bucket)).toBeNull();
    }
    const { bucket: emptyBucket } = createMemoryR2();
    expect(await readMirrorManifest(emptyBucket)).toBeNull();

    const { bucket: legacyBucket } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 7,
        keys: ["a/index.html"],
        entryKeys: { "1": ["a/index.html"] },
        entryTags: { "1": ["t"] },
        pluginKeys: { p: ["pl/index.html"] },
        hashes: { "a/index.html": "h" },
        extraField: true,
      }),
    });
    const legacy = await readMirrorManifest(legacyBucket);
    expect(legacy).toEqual({
      epoch: 7,
      keys: ["a/index.html"],
      entryKeys: { "1": ["a/index.html"] },
      pluginKeys: { p: ["pl/index.html"] },
      hashes: { "a/index.html": "h" },
    });
    expect("entryTags" in legacy!).toBe(false);
    expect("extraField" in legacy!).toBe(false);

    const { bucket: slimBucket } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({ epoch: 8, keys: [] }),
    });
    const slim = await readMirrorManifest(slimBucket);
    expect(slim?.epoch).toBe(8);
    expect(slim?.keys).toEqual([]);
    expect(slim?.entryKeys).toBeUndefined();
    expect("entryTags" in slim!).toBe(false);

    const failingBucket = {
      async get() {
        throw new Error("R2 read failure");
      },
    } as unknown as R2Bucket;
    await expect(readMirrorManifest(failingBucket)).rejects.toThrow("R2 read failure");
  });

  test("renderPathToR2Detailed maps 404/410 to gone, 301/403/500/502/throw to failed, and cancels bodies", async () => {
    let canceled = 0;
    const non200 = new Set([301, 403, 404, 410, 500, 502]);
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/post/throw") throw new Error("ssr boom");
      const status = Number(path.split("/").pop());
      if (!non200.has(status)) return new Response("<html>ok</html>", { status: 200 });
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode("err"));
          },
          cancel() {
            canceled += 1;
          },
        }),
        { status },
      );
    });
    const metaSpy = spyOn(webHostMod, "handleMetaRequest").mockImplementation(
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode("nf"));
            },
            cancel() {
              canceled += 1;
            },
          }),
          { status: 410 },
        ),
    );
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    spies.push(ssrSpy, metaSpy, warnSpy);

    const { bucket, putCalls } = createMemoryR2();
    const env = {} as RinEnv;
    for (const status of [404, 410]) {
      const r = await renderPathToR2Detailed(
        bucket,
        env,
        "https://blog.example",
        `/post/${status}`,
      );
      expect(r.status).toBe("gone");
      expect(r.httpStatus).toBe(status);
    }
    for (const status of [301, 403, 500, 502]) {
      const r = await renderPathToR2Detailed(
        bucket,
        env,
        "https://blog.example",
        `/post/${status}`,
      );
      expect(r.status).toBe("failed");
      expect(r.httpStatus).toBe(status);
    }
    const metaGone = await renderPathToR2Detailed(bucket, env, "https://blog.example", "/rss.xml");
    expect(metaGone.status).toBe("gone");
    expect(metaGone.key).toBe("rss.xml");

    const thrown = await renderPathToR2Detailed(bucket, env, "https://blog.example", "/post/throw");
    expect(thrown.status).toBe("failed");
    expect(thrown.httpStatus).toBeUndefined();

    expect(canceled).toBe(7);
    expect(putCalls).toHaveLength(0);
  });

  test("finalizeSmallMirrorPlan deduplicates overlapping keysToDelete + goneKeys and cleans groups/deps", async () => {
    const { bucket, store, deleteCalls } = createMemoryR2({
      "a/index.html": "A",
      "b/index.html": "B",
      "c/index.html": "C",
      "keep/index.html": "K",
      [DEPS_KEY]: JSON.stringify({
        version: 1,
        byPath: {
          "/a": ["entry:1"],
          "/b": ["entry:2"],
          "/c": ["entry:3"],
          "/keep": ["entry:4"],
        },
      }),
    });
    const { db } = createJobTrackingDb();
    const env = { DB: db, SITE_BUCKET: bucket } as unknown as RinEnv;
    const plan: PreparedMirrorPlan = {
      scope: "deps",
      epoch: 9,
      pathsToWrite: ["/keep", "/a"],
      baseKeys: ["a/index.html", "b/index.html", "keep/index.html", "c/index.html"],
      keysToDelete: ["a/index.html", "b/index.html"],
      prevKeys: ["a/index.html", "b/index.html", "keep/index.html"],
      prevHashes: {
        "a/index.html": "ha",
        "b/index.html": "hb",
        "keep/index.html": "hk",
      },
      entryKeys: {
        "1": ["a/index.html", "keep/index.html"],
        "2": ["b/index.html"],
        "3": ["keep/index.html"],
        "4": ["never-published/index.html"],
      },
      pluginKeys: {
        demo: ["c/index.html", "keep/index.html", "never-published/index.html"],
        empty: ["b/index.html"],
      },
    };
    const stats = await finalizeSmallMirrorPlan(bucket, env, "https://blog.example", plan, [], {
      startedAt: "2026-01-01T00:00:00.000Z",
      unchangedKeys: ["keep/index.html"],
      goneKeys: ["b/index.html", "c/index.html"],
      failedKeys: ["never-published/index.html"],
      hashes: { "keep/index.html": "hk2" },
      depEntries: [{ path: "/keep", tags: ["entry:4", "tag:new"] }],
    });
    expect(stats.deleted).toBe(3);
    for (const k of ["a/index.html", "b/index.html", "c/index.html"]) {
      expect(deleteCalls.filter((d) => d === k).length).toBe(1);
      expect(store.has(k)).toBe(false);
    }
    expect(store.get("keep/index.html")).toBe("K");

    const manifest = JSON.parse(store.get(MANIFEST_KEY)!) as {
      keys: string[];
      hashes: Record<string, string>;
      entryKeys: Record<string, string[]>;
      pluginKeys: Record<string, string[]>;
    };
    expect(manifest.keys).toEqual(["keep/index.html"]);
    expect(manifest.hashes).toEqual({ "keep/index.html": "hk2" });
    expect(manifest.entryKeys).toEqual({ "1": ["keep/index.html"], "3": ["keep/index.html"] });
    expect(manifest.pluginKeys).toEqual({ demo: ["keep/index.html"] });

    const deps = JSON.parse(store.get(DEPS_KEY)!) as { byPath: Record<string, string[]> };
    expect(deps.byPath["/a"]).toBeUndefined();
    expect(deps.byPath["/b"]).toBeUndefined();
    expect(deps.byPath["/c"]).toBeUndefined();
    expect(deps.byPath["/keep"]).toEqual(["entry:4", "tag:new"]);
  });

  test("finalizeSmallMirrorPlan dirty marker guard protects newer mirror:full marker and failed/deps runs", async () => {
    const startedAt = "2026-01-01T00:00:00.000Z";
    const newerAt = "2026-01-01T00:01:00.000Z";
    const olderAt = "2025-12-31T23:59:00.000Z";
    const fullPlan: PreparedMirrorPlan = {
      scope: "full",
      epoch: 1,
      pathsToWrite: ["/"],
      baseKeys: [],
      keysToDelete: [],
      entryKeys: {},
    };
    const newerMarker = JSON.stringify({
      dirty: true,
      updatedAt: newerAt,
      reason: "scheduled:mirror:full",
    });

    const newerRun = createMemoryR2({ [MIRROR_DIRTY_KEY]: newerMarker });
    await finalizeSmallMirrorPlan(
      newerRun.bucket,
      { DB: createJobTrackingDb().db } as unknown as RinEnv,
      "https://blog.example",
      fullPlan,
      ["index.html"],
      { startedAt },
    );
    expect(newerRun.store.get(MIRROR_DIRTY_KEY)).toBe(newerMarker);

    const olderRun = createMemoryR2({
      [MIRROR_DIRTY_KEY]: JSON.stringify({ dirty: true, updatedAt: olderAt }),
    });
    await finalizeSmallMirrorPlan(
      olderRun.bucket,
      { DB: createJobTrackingDb().db } as unknown as RinEnv,
      "https://blog.example",
      fullPlan,
      ["index.html"],
      { startedAt },
    );
    expect(olderRun.store.has(MIRROR_DIRTY_KEY)).toBe(false);

    const failedRun = createMemoryR2({ [MIRROR_DIRTY_KEY]: newerMarker });
    await finalizeSmallMirrorPlan(
      failedRun.bucket,
      { DB: createJobTrackingDb().db } as unknown as RinEnv,
      "https://blog.example",
      fullPlan,
      [],
      { startedAt, failedKeys: ["index.html"] },
    );
    expect(failedRun.store.has(MIRROR_DIRTY_KEY)).toBe(true);

    const depsRun = createMemoryR2({
      [MIRROR_DIRTY_KEY]: JSON.stringify({ dirty: true, updatedAt: olderAt }),
    });
    await finalizeSmallMirrorPlan(
      depsRun.bucket,
      { DB: createJobTrackingDb().db } as unknown as RinEnv,
      "https://blog.example",
      { ...fullPlan, scope: "deps" },
      [],
      { startedAt },
    );
    expect(depsRun.store.has(MIRROR_DIRTY_KEY)).toBe(true);

    // Scheduled successor mirror:full job must keep the dirty marker even with an older marker timestamp.
    const scheduledDb = {
      prepare(sql: string) {
        return {
          bind() {
            return this;
          },
          async first() {
            if (sql.includes("FROM background_jobs")) {
              return {
                id: "job-newer",
                status: "scheduled",
                generation: 2,
                meta_json: "{}",
                dedupe_key: "mirror:full",
              };
            }
            return null;
          },
          async run() {
            return { success: true, meta: { changes: 1 } };
          },
        };
      },
    } as unknown as D1Database;
    const supersededRun = createMemoryR2({
      [MIRROR_DIRTY_KEY]: JSON.stringify({ dirty: true, updatedAt: olderAt }),
    });
    await finalizeSmallMirrorPlan(
      supersededRun.bucket,
      { DB: scheduledDb } as unknown as RinEnv,
      "https://blog.example",
      fullPlan,
      ["index.html"],
      { startedAt, taskJobId: "job-older", taskGeneration: 1 },
    );
    expect(supersededRun.store.has(MIRROR_DIRTY_KEY)).toBe(true);
  });

  test("processMirrorFinalize merges mixed receipts (goneKeys omitted, failedKeys) and cleans job files", async () => {
    const jobId = "mixed-job";
    const planKey = mirrorJobPlanKey(jobId);
    const lockKey = mirrorJobFinalizeLockKey(jobId);
    const { bucket, store } = createMemoryR2({
      "gone0/index.html": "g0",
      "gone1/index.html": "g1",
      "fail/index.html": "f",
      [DEPS_KEY]: JSON.stringify({
        version: 1,
        byPath: { "/gone0": ["entry:1"], "/gone1": ["entry:2"] },
      }),
      [planKey]: JSON.stringify({
        jobId,
        scope: "deps",
        startedAt: "2026-01-01T00:00:00.000Z",
        epoch: 4,
        pathsToWrite: ["/w0", "/w1", "/gone0", "/fail", "/gone1"],
        keysToDelete: [],
        writtenKeys: ["plan-written/index.html"],
        baseKeys: [
          "gone0/index.html",
          "gone1/index.html",
          "fail/index.html",
          "unchanged/index.html",
        ],
        prevKeys: [
          "gone0/index.html",
          "gone1/index.html",
          "fail/index.html",
          "unchanged/index.html",
        ],
        prevHashes: {
          "gone0/index.html": "hg0",
          "gone1/index.html": "hg1",
          "fail/index.html": "hf",
        },
        entryKeys: { "1": ["gone0/index.html", "fail/index.html"] },
        totalChunks: 3,
        absorbedJobs: [{ id: "job-absorbed", generation: 3 }],
        taskJobId: "job-1",
        taskGeneration: 1,
      } satisfies Partial<MirrorJobPlan> as MirrorJobPlan),
      [lockKey]: "1",
      [mirrorJobChunkKey(jobId, 0)]: JSON.stringify({
        chunkIndex: 0,
        writtenKeys: ["w0/index.html"],
        unchangedKeys: ["unchanged/index.html"],
        goneKeys: ["gone0/index.html"],
        hashes: { "w0/index.html": "hw0" },
        depEntries: [{ path: "/w0", tags: ["entry:5"] }],
        processed: 3,
      }),
      [mirrorJobChunkKey(jobId, 1)]: JSON.stringify({
        chunkIndex: 1,
        writtenKeys: ["w1/index.html"],
        processed: 2,
      }),
      [mirrorJobChunkKey(jobId, 2)]: JSON.stringify({
        chunkIndex: 2,
        writtenKeys: [],
        failedKeys: ["fail/index.html"],
        goneKeys: ["gone1/index.html"],
        processed: 2,
      }),
    });
    const { db, jobUpdates } = createJobTrackingDb();
    const env = { DB: db, SITE_BUCKET: bucket } as unknown as RinEnv;

    await processMirrorFinalize(env, { jobId, origin: "https://blog.example" });

    const manifest = JSON.parse(store.get(MANIFEST_KEY)!) as {
      keys: string[];
      hashes?: Record<string, string>;
    };
    expect(manifest.keys).toEqual([
      "fail/index.html",
      "plan-written/index.html",
      "unchanged/index.html",
      "w0/index.html",
      "w1/index.html",
    ]);
    expect(manifest.hashes).toEqual({ "fail/index.html": "hf", "w0/index.html": "hw0" });
    expect(store.has("gone0/index.html")).toBe(false);
    expect(store.has("gone1/index.html")).toBe(false);
    expect(store.get("fail/index.html")).toBe("f");

    const deps = JSON.parse(store.get(DEPS_KEY)!) as { byPath: Record<string, string[]> };
    expect(deps.byPath["/gone0"]).toBeUndefined();
    expect(deps.byPath["/gone1"]).toBeUndefined();
    expect(deps.byPath["/w0"]).toEqual(["entry:5"]);

    expect(store.has(planKey)).toBe(false);
    expect(store.has(lockKey)).toBe(false);
    for (let i = 0; i < 3; i++) expect(store.has(mirrorJobChunkKey(jobId, i))).toBe(false);
    const finishes = jobUpdates.filter((u) => u.sql.includes("status = ?"));
    expect(finishes.map((u) => [u.args[0], ...u.args.slice(-2)])).toEqual([
      ["failed", "job-absorbed", 3],
      ["failed", "job-1", 1],
    ]);
  });

  test("planFull with plugins=null preserves previous.pluginKeys, baseKeys, hashes and blocks deletion", async () => {
    const siteSpy = spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(makeFakeSite());
    const pluginSpy = spyOn(webHostMod, "collectPluginMirrorPaths").mockResolvedValue(
      null as never,
    );
    spies.push(siteSpy, pluginSpy);

    const previousKeys = [
      "index.html",
      "circle/index.html",
      "circle/page/2/index.html",
      "stale/index.html",
    ];
    const makeEnv = () => {
      const { bucket } = createMemoryR2({
        [MANIFEST_KEY]: JSON.stringify({
          epoch: 4,
          keys: previousKeys,
          pluginKeys: { "friend-circle": ["circle/index.html", "circle/page/2/index.html"] },
          hashes: { "circle/index.html": "hc", "stale/index.html": "hs" },
        }),
      });
      return { DB: createJobTrackingDb().db, SITE_BUCKET: bucket } as unknown as RinEnv;
    };

    const fromNull = await prepareMirrorPlan(makeEnv(), { scope: "full" });
    expect(fromNull?.pluginKeys).toEqual({
      "friend-circle": ["circle/index.html", "circle/page/2/index.html"],
    });
    expect(fromNull?.baseKeys).toEqual(["circle/index.html", "circle/page/2/index.html"]);
    expect(fromNull?.keysToDelete).toEqual(["stale/index.html"]);
    expect(fromNull?.pathsToWrite.some((p) => p.startsWith("/circle"))).toBe(false);
    expect(fromNull?.prevHashes).toEqual({ "circle/index.html": "hc" });

    pluginSpy.mockRejectedValue(new Error("collector exploded"));
    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    spies.push(errSpy);
    const fromThrow = await prepareMirrorPlan(makeEnv(), { scope: "full" });
    expect(fromThrow?.pluginKeys).toEqual(fromNull?.pluginKeys);
    expect(fromThrow?.keysToDelete).toEqual(["stale/index.html"]);
  });

  test("full plan with modules.tags=false issues 0 tag queries and omits tag paths; omitted defaults to enabled", async () => {
    const makeEmptyDb = (seenSql: string[]) =>
      ({
        prepare(sql: string) {
          seenSql.push(sql);
          return {
            bind() {
              return this;
            },
            async all() {
              return { results: [] };
            },
          };
        },
        async batch(stmts: unknown[]) {
          return stmts.map(() => ({ results: [] }));
        },
      }) as unknown as D1Database;

    const falseSql: string[] = [];
    spies.push(
      spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValueOnce(
        makeFakeSite({ modules: { tags: false, categories: false, moments: false } as never }),
      ),
      spyOn(webHostMod, "collectPluginMirrorPaths").mockResolvedValue([]),
    );
    const disabledPlan = await prepareMirrorPlan(
      { DB: makeEmptyDb(falseSql), SITE_BUCKET: createMemoryR2().bucket } as unknown as RinEnv,
      { scope: "full" },
    );
    expect(disabledPlan).not.toBeNull();
    expect(falseSql.filter((s) => /\bFROM\s+tags\b|\bentry_tags\b/i.test(s))).toEqual([]);
    expect(disabledPlan!.pathsToWrite).not.toContain("/tags");
    expect(disabledPlan!.pathsToWrite.some((p) => p.startsWith("/tags/"))).toBe(false);

    const omittedSql: string[] = [];
    spies.push(
      spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValueOnce(
        makeFakeSite({ modules: { categories: false, moments: false } as never }),
      ),
    );
    const omittedPlan = await prepareMirrorPlan(
      { DB: makeEmptyDb(omittedSql), SITE_BUCKET: createMemoryR2().bucket } as unknown as RinEnv,
      { scope: "full" },
    );
    expect(omittedPlan?.pathsToWrite).toContain("/tags");
    expect(omittedSql.filter((s) => /\bFROM\s+tags\b/i.test(s)).length).toBeGreaterThan(0);

    // Uninitialized site with structuralTables escalation must return null.
    const uninitSql: string[] = [];
    spies.push(
      spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValueOnce(
        makeFakeSite({ initialized: false }),
      ),
    );
    expect(
      await prepareMirrorPlan(
        { DB: makeEmptyDb(uninitSql), SITE_BUCKET: createMemoryR2().bucket } as unknown as RinEnv,
        { scope: "deps", paths: ["/"], structuralTables: ["entries"] },
      ),
    ).toBeNull();
  });

  test("full plan with modules.tags=true does query tags", async () => {
    const seenSql: string[] = [];
    const siteSpy = spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(makeFakeSite());
    const pluginSpy = spyOn(webHostMod, "collectPluginMirrorPaths").mockResolvedValue([]);
    spies.push(siteSpy, pluginSpy);
    const db = {
      prepare(sql: string) {
        seenSql.push(sql);
        return {
          bind() {
            return this;
          },
          async all() {
            return { results: [] };
          },
        };
      },
      async batch(stmts: unknown[]) {
        return stmts.map(() => ({ results: [] }));
      },
    } as unknown as D1Database;
    const { bucket } = createMemoryR2();
    const plan = await prepareMirrorPlan({ DB: db, SITE_BUCKET: bucket } as unknown as RinEnv, {
      scope: "full",
    });
    expect(plan?.pathsToWrite).toContain("/tags");
    expect(seenSql.filter((s) => /\bFROM\s+tags\b/i.test(s)).length).toBeGreaterThan(0);
  });

  test("resolveMirrorDb preserves bindings and delegates to session only for bookmarked reads", () => {
    const session = {
      tag: "session",
      prepare(this: unknown, sql: string) {
        return { self: this, sql };
      },
      batch(this: unknown, stmts: unknown[]) {
        return { self: this, stmts };
      },
    };
    const calls: string[] = [];
    const db = {
      tag: "root",
      prepare(this: unknown, sql: string) {
        return { self: this, sql };
      },
      async batch(this: unknown) {
        return { self: this };
      },
      withSession(this: unknown, bookmark: string) {
        calls.push(`withSession:${bookmark}:${(this as { tag: string }).tag}`);
        return session;
      },
      async exec(this: unknown, q: string) {
        return { q, tag: (this as { tag: string }).tag };
      },
      async dump(this: unknown) {
        return [(this as { tag: string }).tag];
      },
    };
    const env = { DB: db } as unknown as RinEnv;
    expect(resolveMirrorDb(env) as unknown).toBe(db);
    expect(resolveMirrorDb(env, "") as unknown).toBe(db);
    const noSessionDb = { ...db, withSession: undefined };
    expect(resolveMirrorDb({ DB: noSessionDb } as unknown as RinEnv, "bm") as unknown).toBe(
      noSessionDb,
    );

    const bound = resolveMirrorDb(env, "bm-123");
    expect(bound as unknown).not.toBe(db);
    expect((bound.prepare("SELECT 1") as unknown as { self: unknown }).self).toBe(session);
    expect((bound.batch([] as never) as unknown as { self: unknown }).self).toBe(session);
    expect(bound.withSession("first-unconstrained") as unknown).toBe(session);
    expect(calls).toEqual(["withSession:bm-123:root"]);
    expect(bound.withSession("other") as unknown).toBe(session);
    expect(calls[1]).toBe("withSession:other:root");
    expect(bound.exec).toBeDefined();
    return bound.dump().then((rows) => expect(rows as unknown).toEqual(["root"]));
  });

  test("resolveMirrorDb exec delegates to root db.exec and chunkValues chunks edge cases cleanly", async () => {
    const db = {
      exec: async (q: string) => [`exec:${q}`],
      dump: async () => ["dump"],
    };
    const session = {
      prepare: () => ({}),
      batch: async () => [],
    };
    const bound = resolveMirrorDb(
      { DB: { ...db, withSession: () => session } } as unknown as RinEnv,
      "bm",
    );
    expect((await bound.exec("SELECT 1")) as unknown).toEqual(["exec:SELECT 1"]);
    expect((await bound.dump()) as unknown).toEqual(["dump"]);

    expect(chunkValues([], 3)).toEqual([]);
    expect(chunkValues([1, 2, 3, 4], 2)).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(chunkValues([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkValues([1, 2], 1)).toEqual([[1], [2]]);
    expect(chunkValues([1, 2], 50)).toEqual([[1, 2]]);
    const frozen = Object.freeze([1, 2, 3]);
    const chunks = chunkValues(frozen, 2);
    expect(chunks).toEqual([[1, 2], [3]]);
    chunks[0]!.push(99);
    expect(frozen).toEqual([1, 2, 3]);
  });

  test("inline deps sync reads _rin_mirror_deps.json once and skips write when dep tags are unchanged", async () => {
    const { bucket, store, putCalls } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 4,
        keys: ["post/hello/index.html", "index.html"],
        hashes: {},
      }),
      [DEPS_KEY]: JSON.stringify({
        version: 1,
        byPath: { "/post/hello": ["comments:entry:1", "entry:1"] },
      }),
    });
    let depsGets = 0;
    const origGet = bucket.get.bind(bucket);
    bucket.get = (async (key: string) => {
      if (key === DEPS_KEY) depsGets += 1;
      return origGet(key);
    }) as R2Bucket["get"];

    spies.push(spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(makeFakeSite()));
    const env = { DB: createJobTrackingDb().db, SITE_BUCKET: bucket } as unknown as RinEnv;
    const plan = await prepareMirrorPlan(env, {
      scope: "deps",
      targets: ["comments:entry:1"],
      paths: ["/post/hello"],
    });
    expect(plan).not.toBeNull();
    expect(plan?.depsByPath).toEqual({ "/post/hello": ["comments:entry:1", "entry:1"] });

    await finalizeSmallMirrorPlan(
      bucket,
      env,
      "https://blog.example",
      plan!,
      ["post/hello/index.html"],
      {
        startedAt: "2026-01-01T00:00:00.000Z",
        depEntries: [{ path: "/post/hello", tags: ["entry:1", "comments:entry:1"] }],
      },
    );
    expect(depsGets).toBe(1);
    expect(putCalls).not.toContain(DEPS_KEY);
    expect(JSON.parse(store.get(DEPS_KEY)!).byPath).toEqual({
      "/post/hello": ["comments:entry:1", "entry:1"],
    });
  });

  test("finalizeSmallMirrorPlan writes _rin_mirror_deps.json when dep tags change or keys are deleted", async () => {
    const baseDeps = { version: 1, byPath: { "/post/hello": ["entry:1"] } };
    const { bucket, store, putCalls } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({ epoch: 4, keys: ["post/hello/index.html"], hashes: {} }),
      [DEPS_KEY]: JSON.stringify(baseDeps),
    });
    const env = { DB: createJobTrackingDb().db, SITE_BUCKET: bucket } as unknown as RinEnv;
    const plan: PreparedMirrorPlan = {
      scope: "deps",
      epoch: 4,
      pathsToWrite: ["/post/hello"],
      keysToDelete: [],
      baseKeys: [],
      prevKeys: ["post/hello/index.html"],
      entryKeys: {},
      depsByPath: { "/post/hello": ["entry:1"] },
    };

    await finalizeSmallMirrorPlan(
      bucket,
      env,
      "https://blog.example",
      plan,
      ["post/hello/index.html"],
      {
        startedAt: "2026-01-01T00:00:00.000Z",
        depEntries: [{ path: "/post/hello", tags: ["entry:1", "comments:entry:1"] }],
      },
    );
    expect(putCalls).toContain(DEPS_KEY);
    expect(JSON.parse(store.get(DEPS_KEY)!).byPath["/post/hello"]).toEqual([
      "comments:entry:1",
      "entry:1",
    ]);

    putCalls.length = 0;
    await finalizeSmallMirrorPlan(
      bucket,
      env,
      "https://blog.example",
      { ...plan, depsByPath: { "/post/hello": ["comments:entry:1", "entry:1"] } },
      [],
      {
        startedAt: "2026-01-01T00:00:00.000Z",
        goneKeys: ["post/hello/index.html"],
      },
    );
    expect(putCalls).toContain(DEPS_KEY);
    expect(JSON.parse(store.get(DEPS_KEY)!).byPath["/post/hello"]).toBeUndefined();
  });

  test("prepareMirrorPlan falls back to lookupAffectedPages when target has no direct hit in deps snapshot", async () => {
    const dispose = inputProvenanceMod.registerTableProvenance({
      table: "comments",
      entityIdColumns: ["entry_id"],
      entityTagPrefix: "comments:entry",
    });
    spies.push({ mockRestore: dispose });
    const { bucket } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 4,
        keys: ["post/legacy/index.html", "index.html"],
        hashes: {},
      }),
      [DEPS_KEY]: JSON.stringify({
        version: 1,
        byPath: { "/post/legacy": ["table:comments"] },
      }),
    });
    spies.push(spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(makeFakeSite()));
    const env = { DB: createJobTrackingDb().db, SITE_BUCKET: bucket } as unknown as RinEnv;
    const plan = await prepareMirrorPlan(env, {
      scope: "deps",
      targets: ["comments:entry:42"],
    });
    expect(plan).not.toBeNull();
    expect(plan?.pathsToWrite).toEqual(["/post/legacy"]);
  });

  test("chunked MirrorJobPlan persisted to R2 strips in-memory depsByPath", async () => {
    const paths = Array.from({ length: 12 }, (_, i) => `/post/p-${i}`);
    const byPath = Object.fromEntries(paths.map((p, i) => [p, [`entry:${i + 1}`]]));
    const { bucket, store } = createMemoryR2({
      [MANIFEST_KEY]: JSON.stringify({
        epoch: 4,
        keys: paths.map(publicPathToR2Key),
        hashes: {},
      }),
      [DEPS_KEY]: JSON.stringify({ version: 1, byPath }),
    });
    spies.push(spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(makeFakeSite()));
    const queue = {
      send: async () => undefined,
      sendBatch: async () => undefined,
    };
    const env = {
      DB: createJobTrackingDb().db,
      SITE_BUCKET: bucket,
      TASK_QUEUE: queue,
      MIRROR_SYNC_BATCH_SIZE: "4",
    } as unknown as RinEnv;

    const res = await dispatchMirrorSyncChunked(env, "https://blog.example", {
      scope: "deps",
      paths,
    });
    expect(res.queued).toBe(true);
    const planKey = [...store.keys()].find(
      (k) => k.startsWith("_rin_mirror_job_") && k.endsWith(".json"),
    );
    expect(planKey).toBeDefined();
    const persisted = JSON.parse(store.get(planKey!)!) as Record<string, unknown>;
    expect("depsByPath" in persisted).toBe(false);
  });
});
