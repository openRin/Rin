import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fastReaderMod from "@openrin/blog-core/fast-reader";
import { DEFAULT_R2_CACHE_CONFIG, type PublicSiteConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import * as webHostMod from "@openrin/web-host";
import { normalizeMirrorPath, publicPathToR2Key, r2KeyToPublicPath } from "../mirror/paths.ts";
import { prepareMirrorPlan } from "../mirror/plan.ts";
import { computeMirrorContentHash, renderPathToR2Detailed } from "../mirror/render.ts";
import { readMirrorManifest } from "../mirror/storage.ts";
import { mergeMirrorKeys } from "../mirror/sync-chunked-finalize.ts";
import { MANIFEST_KEY, mirrorJobChunkKey, mirrorJobPlanKey } from "../mirror/types.ts";
import {
  dispatchMirrorSyncChunked,
  processMirrorFinalize,
  processMirrorRenderBatch,
  syncMirrorFull,
  syncMirrorMutation,
} from "../server/mirror.ts";

const DEPS_KEY = "_rin_mirror_deps.json";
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
