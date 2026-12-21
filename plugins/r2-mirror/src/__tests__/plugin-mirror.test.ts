import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PostDeployHookContext } from "@openrin/cli";
import type { RinEnv } from "@openrin/server";
import * as webHostMod from "@openrin/web-host";
import { prepareConfig } from "../deploy/deploy-hooks.ts";
import * as syncMirrorMod from "../deploy/sync-r2-mirror.ts";
import {
  buildMirrorWorkerRoutes,
  buildMirrorZoneCacheRule,
  buildMirrorZoneTransformRules,
  ensureMirrorZoneRules,
  normalizeExtraWorkerRoutes,
} from "../deploy/sync-r2-mirror.ts";
import { parseCacheScopeHeader } from "../mirror/paths.ts";
import { prepareMirrorPlan } from "../mirror/plan.ts";
import * as chunkedMod from "../mirror/sync-chunked.ts";
import { MANIFEST_KEY, type MirrorManifest } from "../mirror/types.ts";
import { handleMirrorAfterApiMutation } from "../server/mirror-hooks.ts";
import { processMirrorSyncMessages } from "../server/mirror-queue.ts";

const spies: Array<{ mockRestore: () => void }> = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createMirrorEnv(manifest?: MirrorManifest) {
  const bucketStore = new Map<string, string>();
  if (manifest) {
    bucketStore.set(MANIFEST_KEY, JSON.stringify(manifest));
  }

  const settingsRows = [
    {
      key: "i18n.config",
      value_json: JSON.stringify({ defaultLocale: "en", enabledLocales: ["en"] }),
    },
    {
      key: "modules.states",
      value_json: JSON.stringify({ moments: false, friends: false, categories: false }),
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
        async run() {
          return { success: true, meta: { changes: 0 } };
        },
        async all<T>() {
          if (sql.includes("FROM site_settings")) {
            return { results: settingsRows } as { results: T[] };
          }
          return { results: [] as T[] };
        },
      };
    },
    async batch(stmts: Array<{ _sql: string }>) {
      return stmts.map((stmt) => {
        if (stmt._sql.includes("FROM site_settings")) {
          return { results: settingsRows };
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
    async delete(key: string) {
      bucketStore.delete(key);
    },
  };

  return {
    DB: mockDb,
    SITE_BUCKET: bucket,
  } as unknown as RinEnv;
}

describe("plugin workerRoutes normalization and Cloudflare rules", () => {
  test("normalizeExtraWorkerRoutes deduplicates and rejects unsafe or core-duplicate routes", () => {
    expect(
      normalizeExtraWorkerRoutes([
        " /go/ ",
        "/s/",
        "/circle/random",
        "/go/",
        "/api/custom",
        "/blob/file",
        "/admin/extra",
        "/assets/x",
        "/fonts/y",
        "/bad/../path",
        "/bad//path",
        "no-leading-slash",
        "/",
        "/has?query=1",
        "/has space",
        "",
        123 as unknown as string,
      ]),
    ).toEqual(["/go/", "/s/", "/circle/random"]);
    expect(normalizeExtraWorkerRoutes(undefined)).toEqual([]);
    expect(normalizeExtraWorkerRoutes([])).toEqual([]);
  });

  test("buildMirrorWorkerRoutes emits prefix wildcards and exact routes", () => {
    const routes = buildMirrorWorkerRoutes(["blog.example.com"], "example.com", [
      "/go/",
      "/s/",
      "/circle/random",
      "/api/ignored",
    ]);
    expect(routes).toEqual([
      { pattern: "blog.example.com/api/*", zone_name: "example.com" },
      { pattern: "blog.example.com/blob/*", zone_name: "example.com" },
      { pattern: "blog.example.com/assets/*", zone_name: "example.com" },
      { pattern: "blog.example.com/fonts/*", zone_name: "example.com" },
      { pattern: "blog.example.com/admin/*", zone_name: "example.com" },
      { pattern: "blog.example.com/go/*", zone_name: "example.com" },
      { pattern: "blog.example.com/s/*", zone_name: "example.com" },
      { pattern: "blog.example.com/circle/random", zone_name: "example.com" },
    ]);
  });

  test("zone transform and cache rules exclude prefix and exact plugin routes", async () => {
    const extras = ["/go/", "/s/", "/circle/random"];
    const transformRules = buildMirrorZoneTransformRules(["blog.example.com"], extras);
    expect(transformRules).toHaveLength(2);
    for (const rule of transformRules) {
      expect(rule.expression).toContain('not starts_with(http.request.uri.path, "/go/")');
      expect(rule.expression).toContain('not starts_with(http.request.uri.path, "/s/")');
      expect(rule.expression).toContain('http.request.uri.path ne "/circle/random"');
    }

    const cacheRule = buildMirrorZoneCacheRule(["blog.example.com"], extras);
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/go/")');
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/s/")');
    expect(cacheRule.expression).toContain('http.request.uri.path ne "/circle/random"');

    const sentPayloads: Array<{ url: string; body: string }> = [];
    await ensureMirrorZoneRules({
      zoneId: "zone-1",
      apiToken: "token-1",
      domains: ["blog.example.com"],
      extraWorkerRoutes: extras,
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        if (init?.method === "PUT") {
          sentPayloads.push({ url: String(url), body: String(init.body ?? "") });
          return new Response("{}", { status: 200 });
        }
        return new Response(JSON.stringify({ result: { rules: [] } }), { status: 200 });
      }) as typeof fetch,
    });
    expect(sentPayloads).toHaveLength(2);
    for (const p of sentPayloads) {
      expect(p.body).toContain('not starts_with(http.request.uri.path, \\"/go/\\")');
      expect(p.body).toContain('http.request.uri.path ne \\"/circle/random\\"');
    }
  });

  test("prepareConfig reads ctx.pluginWorkerRoutes and falls back to plugin-assets.json", async () => {
    const prevDomain = process.env.SITE_DOMAIN;
    const prevBucket = process.env.SITE_BUCKET_NAME;
    const prevZoneId = process.env.CLOUDFLARE_ZONE_ID;
    const prevZoneName = process.env.CLOUDFLARE_ZONE_NAME;
    process.env.SITE_DOMAIN = "blog.example.com";
    process.env.SITE_BUCKET_NAME = "rin-site-test";
    process.env.CLOUDFLARE_ZONE_ID = "zone-123";
    process.env.CLOUDFLARE_ZONE_NAME = "example.com";
    try {
      const bucketSpy = spyOn(syncMirrorMod, "ensureR2Bucket").mockResolvedValue({
        ok: true,
        created: false,
      });
      spies.push(bucketSpy);

      const root = mkdtempSync(join(tmpdir(), "rin-r2-mirror-"));
      tempDirs.push(root);
      mkdirSync(join(root, ".rin/generated"), { recursive: true });
      writeFileSync(
        join(root, ".rin/generated/plugin-assets.json"),
        JSON.stringify({ workerRoutes: ["/from-file/", "/circle/random"] }),
        "utf8",
      );

      const fallbackCtx = {
        root,
        workerName: "rin",
        apiToken: "",
        accountId: "",
        isWorkersCi: false,
        clientDistDir: root,
        remoteBindings: [],
        distConfig: { r2_buckets: [] },
      } as unknown as PostDeployHookContext;
      await prepareConfig(fallbackCtx);
      expect(fallbackCtx.distConfig.routes).toContainEqual({
        pattern: "blog.example.com/from-file/*",
        zone_name: "example.com",
      });
      expect(fallbackCtx.distConfig.routes).toContainEqual({
        pattern: "blog.example.com/circle/random",
        zone_name: "example.com",
      });

      const explicitCtx = {
        ...fallbackCtx,
        pluginWorkerRoutes: ["/from-ctx/"],
        distConfig: { r2_buckets: [] },
      } as unknown as PostDeployHookContext;
      await prepareConfig(explicitCtx);
      expect(explicitCtx.distConfig.routes).toContainEqual({
        pattern: "blog.example.com/from-ctx/*",
        zone_name: "example.com",
      });
      expect(explicitCtx.distConfig.routes).not.toContainEqual({
        pattern: "blog.example.com/from-file/*",
        zone_name: "example.com",
      });
    } finally {
      if (prevDomain === undefined) delete process.env.SITE_DOMAIN;
      else process.env.SITE_DOMAIN = prevDomain;
      if (prevBucket === undefined) delete process.env.SITE_BUCKET_NAME;
      else process.env.SITE_BUCKET_NAME = prevBucket;
      if (prevZoneId === undefined) delete process.env.CLOUDFLARE_ZONE_ID;
      else process.env.CLOUDFLARE_ZONE_ID = prevZoneId;
      if (prevZoneName === undefined) delete process.env.CLOUDFLARE_ZONE_NAME;
      else process.env.CLOUDFLARE_ZONE_NAME = prevZoneName;
    }
  });
});

describe("plugin mirror cache scope and planning", () => {
  test("parseCacheScopeHeader validates plugin:<id> strictly", () => {
    expect(parseCacheScopeHeader("plugin:friend-circle")).toEqual({
      scope: "plugin",
      pluginId: "friend-circle",
    });
    expect(parseCacheScopeHeader("  plugin:a1  ")).toEqual({
      scope: "plugin",
      pluginId: "a1",
    });
    expect(parseCacheScopeHeader("plugin:my-plugin-2")).toEqual({
      scope: "plugin",
      pluginId: "my-plugin-2",
    });

    for (const bad of [
      "plugin:",
      "plugin:a",
      "plugin:-bad",
      "plugin:UPPER",
      "plugin:bad_id",
      "plugin:../escape",
      "plugin: friend-circle",
      `plugin:${"a".repeat(50)}`,
    ]) {
      expect(parseCacheScopeHeader(bad)).toBeNull();
    }
  });

  test("prepareMirrorPlan collects plugin mirror paths in full sync and prunes stale keys", async () => {
    const collectSpy = spyOn(webHostMod, "collectPluginMirrorPaths").mockResolvedValue([
      "/circle",
      "/circle/page/2",
    ]);
    spies.push(collectSpy);

    const env = createMirrorEnv({
      epoch: 1,
      keys: ["index.html", "circle/index.html", "circle/old/index.html"],
      entryKeys: {},
      pluginKeys: {
        "friend-circle": ["circle/index.html", "circle/old/index.html"],
      },
    });

    const plan = await prepareMirrorPlan(env, { scope: "full" });
    expect(plan).not.toBeNull();
    expect(collectSpy).toHaveBeenCalledTimes(1);
    expect(collectSpy.mock.calls[0]?.[3]).toBeUndefined();
    expect(plan!.pathsToWrite).toContain("/circle");
    expect(plan!.pathsToWrite).toContain("/circle/page/2");
    expect(plan!.keysToDelete).toContain("circle/old/index.html");
    expect(plan!.pluginKeys).toEqual({
      "friend-circle": ["circle/index.html"],
    });
  });

  test("prepareMirrorPlan handles incremental plugin:<id> sync and stale key cleanup", async () => {
    const collectSpy = spyOn(webHostMod, "collectPluginMirrorPaths")
      .mockResolvedValueOnce(["/circle"])
      .mockResolvedValueOnce([]);
    spies.push(collectSpy);

    const env = createMirrorEnv({
      epoch: 1,
      keys: ["index.html", "circle/index.html", "circle/page/2/index.html", "other/index.html"],
      entryKeys: {},
      pluginKeys: {
        "friend-circle": ["circle/index.html", "circle/page/2/index.html"],
        "other-plugin": ["other/index.html"],
      },
    });

    const shrinkPlan = await prepareMirrorPlan(env, {
      scope: "plugin",
      pluginId: "friend-circle",
    });
    expect(shrinkPlan).not.toBeNull();
    expect(collectSpy.mock.calls[0]?.[3]).toEqual({ pluginId: "friend-circle" });
    expect(shrinkPlan!.pathsToWrite).toEqual(["/circle"]);
    expect(shrinkPlan!.keysToDelete).toEqual(["circle/page/2/index.html"]);
    expect(shrinkPlan!.pluginKeys).toEqual({
      "friend-circle": ["circle/index.html"],
      "other-plugin": ["other/index.html"],
    });

    const disablePlan = await prepareMirrorPlan(env, {
      scope: "plugin",
      pluginId: "friend-circle",
    });
    expect(disablePlan).not.toBeNull();
    expect(disablePlan!.pathsToWrite).toEqual([]);
    expect(disablePlan!.keysToDelete).toEqual(["circle/index.html", "circle/page/2/index.html"]);
    expect(disablePlan!.pluginKeys).toEqual({
      "other-plugin": ["other/index.html"],
    });
  });

  test("handleMirrorAfterApiMutation enqueues plugin scope and queue dedup keeps distinct plugins separate", async () => {
    const sent: unknown[] = [];
    const env = {
      ...createMirrorEnv(),
      TASK_QUEUE: {
        send: async (msg: unknown) => {
          sent.push(msg);
        },
      },
    } as unknown as RinEnv;

    const res = await handleMirrorAfterApiMutation({
      env,
      request: new Request("https://blog.example.com/api/v1/plugins/friend-circle/sync", {
        method: "POST",
      }),
      pathname: "/api/v1/plugins/friend-circle/sync",
      method: "POST",
      origin: "https://blog.example.com",
      cacheScopeHeader: "plugin:friend-circle",
      parsedBody: null,
      response: new Response("{}", { status: 200 }),
    });
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect((sent[0] as { type: string; data: { cacheScopeHeader: string } }).type).toBe(
      "mirror:sync",
    );
    expect((sent[0] as { data: { cacheScopeHeader: string } }).data.cacheScopeHeader).toBe(
      "plugin:friend-circle",
    );

    const dispatchSpy = spyOn(chunkedMod, "dispatchMirrorSyncChunked").mockResolvedValue({
      queued: false,
      written: 1,
      total: 1,
    });
    spies.push(dispatchSpy);

    const acked: string[] = [];
    const mkMsg = (id: string, pluginId: string) =>
      ({
        body: {
          type: "mirror:sync",
          data: {
            origin: "https://blog.example.com",
            pathname: `/api/v1/plugins/${pluginId}`,
            method: "POST",
            cacheScopeHeader: `plugin:${pluginId}`,
          },
        },
        ack: () => acked.push(id),
        retry: () => {},
      }) as unknown as Message<unknown>;

    await processMirrorSyncMessages(
      [mkMsg("1", "plugin-alpha"), mkMsg("2", "plugin-beta"), mkMsg("3", "plugin-alpha")],
      env,
    );
    expect(dispatchSpy).toHaveBeenCalledTimes(2);
    expect(dispatchSpy.mock.calls.map((c) => c[2])).toEqual([
      { scope: "plugin", pluginId: "plugin-alpha" },
      { scope: "plugin", pluginId: "plugin-beta" },
    ]);
    expect(acked).toEqual(["1", "3", "2"]);
  });

  test("loadPluginMirrorPaths failure preserves plugin pages instead of pruning and missing manifest skips incremental rebuild", async () => {
    const collectSpy = spyOn(webHostMod, "collectPluginMirrorPaths").mockRejectedValue(
      new Error("collector boom"),
    );
    spies.push(collectSpy);

    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    spies.push(errSpy);

    const envWithManifest = createMirrorEnv({
      epoch: 1,
      keys: ["index.html", "circle/index.html"],
      entryKeys: {},
      pluginKeys: {
        "friend-circle": ["circle/index.html"],
      },
    });

    // Full sync must preserve prev plugin keys when collector throws
    const fullPlan = await prepareMirrorPlan(envWithManifest, { scope: "full" });
    expect(fullPlan).not.toBeNull();
    expect(fullPlan!.keysToDelete).not.toContain("circle/index.html");
    expect(fullPlan!.pluginKeys).toEqual({
      "friend-circle": ["circle/index.html"],
    });

    // Incremental plugin sync must abort (return null) when collector throws
    const pluginPlan = await prepareMirrorPlan(envWithManifest, {
      scope: "plugin",
      pluginId: "friend-circle",
    });
    expect(pluginPlan).toBeNull();

    // Missing manifest on an uninitialized site must NOT trigger a full rebuild on incremental scope
    const emptyEnv = createMirrorEnv(undefined);
    expect(await prepareMirrorPlan(emptyEnv, { scope: "friends" })).toBeNull();
    expect(await prepareMirrorPlan(emptyEnv, { scope: "moments" })).toBeNull();
    expect(await prepareMirrorPlan(emptyEnv, { scope: "entry", entryId: 1 })).toBeNull();
  });
});
