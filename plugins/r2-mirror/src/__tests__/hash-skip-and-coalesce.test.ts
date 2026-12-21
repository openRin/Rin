import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fastReaderMod from "@openrin/blog-core/fast-reader";
import { DEFAULT_R2_CACHE_CONFIG, type PublicSiteConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import * as webHostMod from "@openrin/web-host";
import { prepareMirrorPlan } from "../mirror/plan.ts";
import { computeMirrorContentHash, renderPathToR2Detailed } from "../mirror/render.ts";
import { purgeCloudflareZoneUrls } from "../mirror/storage.ts";
import { syncMirrorFull, syncMirrorMutation } from "../mirror/sync-direct.ts";
import { MANIFEST_KEY, MIRROR_DIRTY_KEY } from "../mirror/types.ts";
import { handleMirrorQueueBatch } from "../server/mirror-hooks.ts";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

function createMemoryBucket() {
  const store = new Map<string, { body: string | Uint8Array; opts?: R2PutOptions }>();
  const putCalls: string[] = [];
  const deleteCalls: string[] = [];
  const bucket = {
    get: async (key: string) => {
      const item = store.get(key);
      if (!item) return null;
      const text = typeof item.body === "string" ? item.body : new TextDecoder().decode(item.body);
      return { text: async () => text, etag: "etag-1" };
    },
    put: async (key: string, body: string | Uint8Array, opts?: R2PutOptions) => {
      putCalls.push(key);
      store.set(key, { body, opts });
      return null;
    },
    delete: async (key: string | string[]) => {
      if (Array.isArray(key)) {
        for (const k of key) {
          deleteCalls.push(k);
          store.delete(k);
        }
      } else {
        deleteCalls.push(key);
        store.delete(key);
      }
    },
    head: async () => null,
    list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
  } as unknown as R2Bucket;
  return { bucket, store, putCalls, deleteCalls };
}

describe("r2-mirror hash-skip, failure accuracy, category filter & coalescing", () => {
  test("renderPathToR2Detailed skips R2.put on matching hash and reports non-200 failure explicitly", async () => {
    const html = "<html><body>same</body></html>";
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(
      async () =>
        new Response(html, {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    );
    spies.push(ssrSpy);

    const { bucket, putCalls } = createMemoryBucket();
    const env = { DB: {} as D1Database, SITE_ORIGIN: "https://blog.example" } as unknown as RinEnv;
    const expectedHash = await computeMirrorContentHash(
      "text/html; charset=utf-8",
      "no-cache, max-age=0, must-revalidate",
      new TextEncoder().encode(html),
    );

    const skipped = await renderPathToR2Detailed(
      bucket,
      env,
      "https://blog.example",
      "/post/same",
      undefined,
      DEFAULT_R2_CACHE_CONFIG,
      undefined,
      expectedHash,
    );
    expect(skipped).toEqual({
      status: "unchanged",
      key: "post/same/index.html",
      hash: expectedHash,
    });
    expect(putCalls).toHaveLength(0);

    const written = await renderPathToR2Detailed(
      bucket,
      env,
      "https://blog.example",
      "/post/same",
      undefined,
      DEFAULT_R2_CACHE_CONFIG,
      undefined,
      "0000000000000000",
    );
    expect(written.status).toBe("written");
    expect(written.hash).toBe(expectedHash);
    expect(putCalls).toEqual(["post/same/index.html"]);

    let bodyCanceled = false;
    ssrSpy.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode("err"));
            },
            cancel() {
              bodyCanceled = true;
            },
          }),
          { status: 500 },
        ),
    );
    const failed = await renderPathToR2Detailed(
      bucket,
      env,
      "https://blog.example",
      "/post/boom",
      undefined,
      DEFAULT_R2_CACHE_CONFIG,
    );
    expect(failed.status).toBe("failed");
    expect(failed.httpStatus).toBe(500);
    expect(bodyCanceled).toBe(true);
  });

  test("purgeCloudflareZoneUrls encodes zoneId, sets AbortSignal, and cancels response body", async () => {
    let seenUrl = "";
    let seenSignal: AbortSignal | undefined;
    let bodyCanceled = false;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input, init) => {
      seenUrl = String(input);
      seenSignal = init?.signal ?? undefined;
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode("{}"));
          },
          cancel() {
            bodyCanceled = true;
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch);
    spies.push(fetchSpy);

    const purged = await purgeCloudflareZoneUrls(
      { CF_ZONE_ID: "zone/with spaces", CF_API_TOKEN: "tok" } as unknown as RinEnv,
      ["https://blog.example/"],
    );
    expect(purged).toBe(1);
    expect(seenUrl).toBe(
      "https://api.cloudflare.com/client/v4/zones/zone%2Fwith%20spaces/purge_cache",
    );
    expect(seenSignal).toBeDefined();
    expect(bodyCanceled).toBe(true);
  });

  test("syncMirrorFull skips purging unchanged keys, records failed count, and forwards preloadedSite", async () => {
    const { bucket, store, putCalls } = createMemoryBucket();
    const fakeSite = {
      cacheEpoch: 3,
      pageSize: 10,
      i18n: { defaultLocale: "en", enabledLocales: ["en"] },
      modules: {},
    } as unknown as PublicSiteConfig;
    const siteSpy = spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(fakeSite);
    spies.push(siteSpy);

    const sameHash = await computeMirrorContentHash(
      "text/html; charset=utf-8",
      "no-cache, max-age=0, must-revalidate",
      new TextEncoder().encode("<html>same</html>"),
    );
    store.set(MANIFEST_KEY, {
      body: JSON.stringify({
        epoch: 2,
        keys: ["index.html", "archive/index.html"],
        entryKeys: {},
        hashes: { "index.html": sameHash },
      }),
    });
    store.set(MIRROR_DIRTY_KEY, {
      body: JSON.stringify({ dirty: true, updatedAt: "2026-01-01T00:00:00Z" }),
    });

    const purgedUrls: string[] = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { files?: string[] };
      if (payload.files) purgedUrls.push(...payload.files);
      return new Response("{}", { status: 200 });
    }) as typeof fetch);
    const seenSiteOpts: unknown[] = [];
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(
      async (req, _env, _ctx, opts) => {
        seenSiteOpts.push(opts?.preloadedSite);
        const path = new URL(req.url).pathname;
        if (path === "/") {
          return new Response("<html>same</html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
        return new Response("fail", { status: 500 });
      },
    );
    const metaSpy = spyOn(webHostMod, "handleMetaRequest").mockImplementation(
      async () =>
        new Response("<xml/>", {
          status: 200,
          headers: { "Content-Type": "application/xml; charset=utf-8" },
        }),
    );
    spies.push(fetchSpy, ssrSpy, metaSpy);

    const mockDb = {
      prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }),
      batch: async () => [{ results: [] }, { results: [] }],
    } as unknown as D1Database;
    const env = {
      DB: mockDb,
      SITE_BUCKET: bucket,
      CF_ZONE_ID: "z1",
      CF_API_TOKEN: "t1",
    } as unknown as RinEnv;

    const result = await syncMirrorFull(env, "https://blog.example");
    expect(result.unchanged).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBeGreaterThanOrEqual(1);
    expect(putCalls).not.toContain("index.html");
    expect(purgedUrls).not.toContain("https://blog.example/");
    expect(seenSiteOpts.every((s) => s === fakeSite)).toBe(true);
    // Dirty marker must remain when failures occur
    expect(store.has(MIRROR_DIRTY_KEY)).toBe(true);

    // syncMirrorMutation also forwards preloadedSite
    seenSiteOpts.length = 0;
    const mutResult = await syncMirrorMutation(env, "https://blog.example", { scope: "friends" });
    expect(mutResult.scope).toBe("friends");
    expect(seenSiteOpts.every((s) => s === fakeSite)).toBe(true);
  });

  test("prepareMirrorPlan entry scope includes all categories on move/delete and handles missing categories table", async () => {
    const fakeSite = {
      cacheEpoch: 2,
      pageSize: 10,
      i18n: { defaultLocale: "en", enabledLocales: ["en", "zh-CN"] },
      modules: { categories: true },
    } as unknown as PublicSiteConfig;
    const siteSpy = spyOn(fastReaderMod, "fetchSiteContextFast").mockResolvedValue(fakeSite);
    spies.push(siteSpy);

    const { bucket, store } = createMemoryBucket();
    store.set(MANIFEST_KEY, {
      body: JSON.stringify({
        epoch: 1,
        keys: ["post/a/index.html"],
        entryKeys: { "1": ["post/a/index.html"] },
      }),
    });

    const executedSql: string[] = [];
    const mockDb = {
      prepare: (sql: string) => ({
        _sql: sql,
        bind: () => ({ _sql: sql }),
      }),
      batch: async (stmts: Array<{ _sql: string }>) => {
        for (const s of stmts) executedSql.push(s._sql);
        return stmts.map((s) => {
          if (s._sql.includes("FROM categories")) {
            return { results: [{ slug: "old-cat" }, { slug: "new-cat" }, { slug: "other" }] };
          }
          if (s._sql.includes("COUNT(*) AS cnt FROM entries")) return { results: [{ cnt: 1 }] };
          if (s._sql.includes("FROM entries WHERE")) {
            return { results: [{ id: 1, slug: "a", type: "post", listed: 1 }] };
          }
          return { results: [] };
        });
      },
    } as unknown as D1Database;

    // Moving a post from old-cat -> new-cat must include all category slugs
    // so unchanged categories are skipped by hash while old-cat is invalidated.
    const movePlan = await prepareMirrorPlan(
      { DB: mockDb, SITE_BUCKET: bucket } as unknown as RinEnv,
      { scope: "entry", entryId: 1 },
    );
    expect(executedSql).toContain("SELECT slug FROM categories");
    expect(executedSql.some((q) => q.includes("affected_cats"))).toBe(false);
    for (const slug of ["old-cat", "new-cat", "other"]) {
      expect(movePlan!.pathsToWrite).toContain(`/categories/${slug}`);
      expect(movePlan!.pathsToWrite).toContain(`/zh-cn/categories/${slug}`);
    }

    // Deleting a post (entry row no longer returned) must also include all categories.
    const deleteSql: string[] = [];
    const deleteDb = {
      prepare: (sql: string) => ({ _sql: sql, bind: () => ({ _sql: sql }) }),
      batch: async (stmts: Array<{ _sql: string }>) => {
        for (const s of stmts) deleteSql.push(s._sql);
        return stmts.map((s) => {
          if (s._sql.includes("FROM categories")) {
            return { results: [{ slug: "old-cat" }, { slug: "new-cat" }] };
          }
          if (s._sql.includes("COUNT(*) AS cnt FROM entries")) return { results: [{ cnt: 0 }] };
          return { results: [] };
        });
      },
    } as unknown as D1Database;
    const deletePlan = await prepareMirrorPlan(
      { DB: deleteDb, SITE_BUCKET: bucket } as unknown as RinEnv,
      { scope: "entry", entryId: 1 },
    );
    expect(deleteSql).toContain("SELECT slug FROM categories");
    expect(deletePlan!.pathsToWrite).toContain("/categories/old-cat");
    expect(deletePlan!.pathsToWrite).toContain("/zh-cn/categories/old-cat");
    expect(deletePlan!.pathsToWrite).toContain("/categories/new-cat");
    expect(deletePlan!.pathsToWrite).toContain("/zh-cn/categories/new-cat");

    // Gracefully handles missing categories table
    const fallbackDb = {
      prepare: (sql: string) => ({ _sql: sql, bind: () => ({ _sql: sql }) }),
      batch: async (stmts: Array<{ _sql: string }>) => {
        if (stmts.some((s) => s._sql.includes("FROM categories"))) {
          throw new Error("no such table: categories");
        }
        return stmts.map((s) => {
          if (s._sql.includes("COUNT(*) AS cnt FROM entries")) return { results: [{ cnt: 1 }] };
          if (s._sql.includes("FROM entries WHERE")) {
            return { results: [{ id: 1, slug: "a", type: "post", listed: 1 }] };
          }
          return { results: [] };
        });
      },
    } as unknown as D1Database;
    const fallbackPlan = await prepareMirrorPlan(
      { DB: fallbackDb, SITE_BUCKET: bucket } as unknown as RinEnv,
      { scope: "entry", entryId: 1 },
    );
    expect(fallbackPlan).not.toBeNull();
    expect(fallbackPlan!.pathsToWrite.some((p) => p.includes("/categories/"))).toBe(false);
  });

  test("handleMirrorQueueBatch coalesces multiple compiled entryIds into tiered hot and tail mirror:sync messages", async () => {
    const sent: unknown[] = [];
    const { bucket } = createMemoryBucket();
    const env = {
      SITE_BUCKET: bucket,
      SITE_ORIGIN: "https://blog.example",
      TASK_QUEUE: {
        send: async (msg: unknown) => {
          sent.push(msg);
        },
      },
    } as unknown as RinEnv;

    const batch = {
      messages: [
        {
          body: { type: "entries:compile-translation", data: { entryId: 12 } },
          ack() {},
          retry() {},
        },
        {
          body: { type: "entries:compile-translation", data: { entryId: 5 } },
          ack() {},
          retry() {},
        },
        {
          body: { type: "entries:compile-translation", data: { entryId: 12 } },
          ack() {},
          retry() {},
        },
      ],
    } as unknown as MessageBatch<unknown>;

    await handleMirrorQueueBatch(batch, env, async () => ({ invalidated: true }));
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual({
      type: "mirror:sync",
      data: {
        origin: "https://blog.example",
        pathname: "/api/v1/admin/entries",
        method: "PUT",
        cacheScopeHeader: "entry:5,12",
        entryIds: [5, 12],
        tier: "hot",
      },
    });
    expect(sent[1]).toEqual({
      type: "mirror:sync",
      data: {
        origin: "https://blog.example",
        pathname: "/api/v1/admin/entries",
        method: "PUT",
        cacheScopeHeader: "entry:5,12",
        entryIds: [5, 12],
        tier: "tail",
      },
    });
  });
});
