import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RinEnv } from "@openrin/server";
import { D1_SKIP_BOOKMARK_HEADER } from "@openrin/server/d1-session";
import type { WebAssetManifest } from "@openrin/web-host/asset-manifest";
import {
  computeClientAssetsFingerprint,
  readClientManifestAssetHash,
  triggerDeployMirrorRefreshIfNeeded,
} from "../deploy/lib-r2-deploy-refresh.ts";
import {
  buildMirrorZoneCacheRule,
  buildMirrorZoneTransformRules,
} from "../deploy/lib-r2-zone-rules.ts";
import { buildMirrorWorkerRoutes } from "../deploy/sync-r2-mirror.ts";
import {
  computeAssetManifestHash,
  StaleWorkerAssetsError,
  setWorkerAssetManifestOverrideForTest,
} from "../mirror/asset-fingerprint.ts";
import { readMirrorStatusSnapshot } from "../mirror/status-cache.ts";
import { processMirrorRenderBatch } from "../mirror/sync-chunked.ts";
import { finalizeSmallMirrorPlan, processMirrorFinalize } from "../mirror/sync-chunked-finalize.ts";
import {
  ASSETS_HASH_KEY,
  DEPLOY_ASSETS_HASH_HEADER,
  DEPLOY_FINGERPRINT_HEADER,
  DEPLOY_NONCE_HEADER,
  DEPLOY_NONCE_KEY,
  MANIFEST_KEY,
  MIRROR_DIRTY_KEY,
  type MirrorJobPlan,
  mirrorJobPlanKey,
  SUMMARY_KEY,
} from "../mirror/types.ts";
import { handleMirrorQueueBatch } from "../server/mirror-hooks.ts";
import { processMirrorSyncMessages } from "../server/mirror-queue.ts";
import { createPublicMirrorRoutes } from "../server/routes.ts";
import { createJobDb } from "./job-db.ts";

afterEach(() => {
  setWorkerAssetManifestOverrideForTest(undefined);
});

function createMockMirrorEnv() {
  const stored = new Map<string, string>();
  const queued: unknown[] = [];
  const operations: string[] = [];

  const bucket = {
    get: async (key: string) => {
      const val = stored.get(key);
      return val !== undefined ? { text: async () => val } : null;
    },
    put: async (key: string, val: string) => {
      operations.push(`put:${key}`);
      stored.set(key, String(val));
    },
    delete: async (key: string) => {
      operations.push(`delete:${key}`);
      stored.delete(key);
    },
    head: async () => null,
    list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
    createMultipartUpload: async () => ({}),
  } as unknown as R2Bucket;

  const queue = {
    send: async (msg: unknown) => {
      operations.push("queue:send");
      queued.push(msg);
    },
    sendBatch: async () => {},
  } as unknown as Queue<unknown>;

  const env = {
    DB: createJobDb(),
    SITE_BUCKET: bucket,
    TASK_QUEUE: queue,
    SITE_ORIGIN: "https://blog.example.com",
  } as unknown as RinEnv;

  return { env, stored, queued, operations };
}

function createTempClientDist(): string {
  const dir = mkdtempSync(join(tmpdir(), "rin-mirror-assets-"));
  mkdirSync(join(dir, "assets"), { recursive: true });
  mkdirSync(join(dir, "fonts"), { recursive: true });
  mkdirSync(join(dir, "admin/assets"), { recursive: true });
  writeFileSync(join(dir, "assets/main-aaa111.css"), "body { color: #111; }", "utf8");
  writeFileSync(join(dir, "assets/boot-bbb222.js"), "console.log('boot');", "utf8");
  writeFileSync(join(dir, "fonts/inter.woff2"), "font-binary-v1", "utf8");
  writeFileSync(join(dir, "admin/index.html"), "<html>admin</html>", "utf8");
  writeFileSync(join(dir, "admin/assets/admin-ccc333.js"), "console.log('admin');", "utf8");
  writeFileSync(join(dir, "_headers"), "/assets/*\n  Cache-Control: public", "utf8");
  return dir;
}

describe("r2-mirror Worker routes & Zone rules", () => {
  test("buildMirrorWorkerRoutes outputs all 5 Worker routes per domain", () => {
    const routes = buildMirrorWorkerRoutes(["demo.openrin.org", "blog.example.com"]);
    expect(routes).toEqual([
      { pattern: "demo.openrin.org/api/*", zone_name: "openrin.org" },
      { pattern: "demo.openrin.org/blob/*", zone_name: "openrin.org" },
      { pattern: "demo.openrin.org/assets/*", zone_name: "openrin.org" },
      { pattern: "demo.openrin.org/fonts/*", zone_name: "openrin.org" },
      { pattern: "demo.openrin.org/admin/*", zone_name: "openrin.org" },
      { pattern: "blog.example.com/api/*", zone_name: "example.com" },
      { pattern: "blog.example.com/blob/*", zone_name: "example.com" },
      { pattern: "blog.example.com/assets/*", zone_name: "example.com" },
      { pattern: "blog.example.com/fonts/*", zone_name: "example.com" },
      { pattern: "blog.example.com/admin/*", zone_name: "example.com" },
    ]);

    const overridden = buildMirrorWorkerRoutes(["sub.blog.co.uk"], "blog.co.uk");
    expect(overridden).toHaveLength(5);
    expect(overridden.every((r) => r.zone_name === "blog.co.uk")).toBe(true);
  });

  test("lib-r2-zone-rules returns 2 Transform Rules without Admin SPA rule and excludes static prefixes", () => {
    const transformRules = buildMirrorZoneTransformRules(["demo.openrin.org"]);
    expect(transformRules).toHaveLength(2);
    expect(transformRules.some((r) => r.description.includes("Admin SPA"))).toBe(false);

    for (const rule of transformRules) {
      expect(rule.expression).toContain('http.host in {"demo.openrin.org"}');
      expect(rule.expression).toContain('not starts_with(http.request.uri.path, "/api/")');
      expect(rule.expression).toContain('not starts_with(http.request.uri.path, "/blob/")');
      expect(rule.expression).toContain('not starts_with(http.request.uri.path, "/admin/")');
      expect(rule.expression).toContain('not starts_with(http.request.uri.path, "/assets/")');
      expect(rule.expression).toContain('not starts_with(http.request.uri.path, "/fonts/")');
      expect(rule.expression).toContain('not starts_with(http.request.uri.path, "/_rin_")');
    }

    const cacheRule = buildMirrorZoneCacheRule(["demo.openrin.org"]);
    expect(cacheRule.action).toBe("set_cache_settings");
    expect(cacheRule.action_parameters.browser_ttl).toEqual({ mode: "respect_origin" });
    expect(cacheRule.action_parameters.edge_ttl).toEqual({
      mode: "respect_origin",
      status_code_ttl: [{ status_code_range: { from: 400, to: 599 }, value: 0 }],
    });
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/api/")');
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/blob/")');
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/admin/")');
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/assets/")');
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/fonts/")');
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/_rin_")');
  });
});

describe("client assets fingerprint & deploy refresh trigger", () => {
  test("computeClientAssetsFingerprint is deterministic and reacts to filename/content changes", () => {
    const dir = createTempClientDist();
    try {
      const h1 = computeClientAssetsFingerprint(dir);
      const h2 = computeClientAssetsFingerprint(dir);
      expect(h1).toMatch(/^[0-9a-f]{64}$/);
      expect(h1).toBe(h2);

      // Admin-only changes do not alter public HTML asset references
      writeFileSync(join(dir, "admin/assets/admin-ddd444.js"), "console.log('admin-v2');", "utf8");
      expect(computeClientAssetsFingerprint(dir)).toBe(h1);

      // Content change under assets/ alters fingerprint
      writeFileSync(join(dir, "assets/main-aaa111.css"), "body { color: #222; }", "utf8");
      const h3 = computeClientAssetsFingerprint(dir);
      expect(h3).not.toBe(h1);

      // Filename change under fonts/ alters fingerprint
      writeFileSync(join(dir, "fonts/inter-bold.woff2"), "font-binary-v1", "utf8");
      const h4 = computeClientAssetsFingerprint(dir);
      expect(h4).not.toBe(h3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("triggerDeployMirrorRefreshIfNeeded handles uninitialized, unchanged, refreshed, and fallback-dirty", async () => {
    const dir = createTempClientDist();
    try {
      const r2Objects = new Map<string, string>();
      let refreshStatus = 202;
      let lastRefreshNonce: string | null = null;

      const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        const r2Match = url.match(/\/r2\/buckets\/[^/]+\/objects\/(.+)$/);
        if (r2Match) {
          const key = decodeURIComponent(r2Match[1]!);
          if (method === "GET") {
            const val = r2Objects.get(key);
            return val !== undefined
              ? new Response(val, { status: 200 })
              : new Response("Not Found", { status: 404 });
          }
          if (method === "PUT") {
            r2Objects.set(key, String(init?.body ?? ""));
            return new Response(JSON.stringify({ success: true }), { status: 200 });
          }
          if (method === "DELETE") {
            r2Objects.delete(key);
            return new Response(JSON.stringify({ success: true }), { status: 200 });
          }
        }
        if (url === "https://demo.openrin.org/api/v1/mirror/deploy-refresh" && method === "POST") {
          const headers = new Headers(init?.headers);
          lastRefreshNonce = headers.get(DEPLOY_NONCE_HEADER);
          if (headers.get("X-Rin-Mirror-Bootstrap") === "1") {
            r2Objects.delete(DEPLOY_NONCE_KEY);
            return Response.json(
              { ok: true, queued: false, skipped: "site-uninitialized" },
              { status: 200 },
            );
          }
          if (refreshStatus >= 200 && refreshStatus < 300) {
            r2Objects.delete(DEPLOY_NONCE_KEY);
            return Response.json({ ok: true, queued: true }, { status: refreshStatus });
          }
          return Response.json({ ok: false }, { status: refreshStatus });
        }
        return new Response(`Unexpected ${method} ${url}`, { status: 500 });
      }) as typeof fetch;

      const base = {
        clientDistDir: dir,
        bucketName: "rin-demo-site",
        primaryDomain: "demo.openrin.org",
        accountId: "acc-123",
        apiToken: "tok-123",
        fetchImpl: mockFetch,
        retryDelaysMs: [0, 0],
      };

      // 1. Uninitialized site: sends bootstrap check, worker reports site-uninitialized -> stores hash without refresh
      const r1 = await triggerDeployMirrorRefreshIfNeeded(base);
      expect(r1.action).toBe("skipped-uninitialized");
      expect(lastRefreshNonce).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.parse(r2Objects.get(ASSETS_HASH_KEY)!).hash).toBe(r1.nextHash);
      lastRefreshNonce = null;

      // 2. Manifest exists + hash unchanged: skips rebuild
      r2Objects.set(
        MANIFEST_KEY,
        JSON.stringify({ epoch: 1, keys: ["index.html"], entryKeys: {} }),
      );
      const r2 = await triggerDeployMirrorRefreshIfNeeded(base);
      expect(r2.action).toBe("skipped-unchanged");
      expect(lastRefreshNonce).toBeNull();

      // 3. Asset hash changed: writes nonce, POSTs deploy-refresh, does NOT prematurely commit ASSETS_HASH_KEY from CI
      writeFileSync(join(dir, "assets/main-zzz999.css"), "body { color: #333; }", "utf8");
      const r3 = await triggerDeployMirrorRefreshIfNeeded(base);
      expect(r3.action).toBe("refreshed");
      expect(lastRefreshNonce).toMatch(/^[0-9a-f]{64}$/);
      // Still holds r1's hash until Worker finalize commits the completed rebuild.
      expect(JSON.parse(r2Objects.get(ASSETS_HASH_KEY)!).hash).toBe(r1.nextHash);

      // Simulate Worker finalize committing r3's hash + manifestHash.
      r2Objects.set(ASSETS_HASH_KEY, JSON.stringify({ hash: r3.nextHash }));

      // 4. Asset hash changed again + Worker fails (503): deletes nonce and writes dirty fallback
      writeFileSync(join(dir, "assets/main-yyy888.css"), "body { color: #444; }", "utf8");
      refreshStatus = 503;
      const r4 = await triggerDeployMirrorRefreshIfNeeded(base);
      expect(r4.action).toBe("fallback-dirty");
      expect(r2Objects.has(DEPLOY_NONCE_KEY)).toBe(false);
      expect(JSON.parse(r2Objects.get(MIRROR_DIRTY_KEY)!).dirty).toBe(true);
      // Hash remains previous hash so next deploy retries cleanly if not rebuilt
      expect(JSON.parse(r2Objects.get(ASSETS_HASH_KEY)!).hash).toBe(r3.nextHash);

      // 5. Transient 404 during Worker edge propagation retries and succeeds on 202
      let propagationAttempts = 0;
      const retryFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === "https://demo.openrin.org/api/v1/mirror/deploy-refresh") {
          propagationAttempts += 1;
          if (propagationAttempts < 2) {
            return new Response("Not Found", { status: 404 });
          }
          r2Objects.delete(DEPLOY_NONCE_KEY);
          return Response.json({ ok: true, queued: true }, { status: 202 });
        }
        return mockFetch(input, init);
      }) as typeof fetch;
      const r5 = await triggerDeployMirrorRefreshIfNeeded({
        ...base,
        fetchImpl: retryFetch,
        retryDelaysMs: [0, 0],
      });
      expect(r5.action).toBe("refreshed");
      expect(propagationAttempts).toBe(2);
      // Worker finalize is responsible for advancing ASSETS_HASH_KEY.
      expect(JSON.parse(r2Objects.get(ASSETS_HASH_KEY)!).hash).toBe(r3.nextHash);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("POST /v1/mirror/deploy-refresh", () => {
  const validNonce = "a".repeat(64);
  const wrongNonce = "b".repeat(64);

  test("valid nonce consumes nonce before dispatch, queues async sync, and rejects replay", async () => {
    const app = createPublicMirrorRoutes();
    const { env, stored, queued, operations } = createMockMirrorEnv();
    stored.set(
      DEPLOY_NONCE_KEY,
      JSON.stringify({ nonce: validNonce, expiresAt: Date.now() + 60_000 }),
    );

    const res = await app.fetch(
      new Request("https://blog.example.com/deploy-refresh", {
        method: "POST",
        headers: { [DEPLOY_NONCE_HEADER]: validNonce },
      }),
      env,
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, queued: true });
    expect(res.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBe("1");
    expect(stored.has(DEPLOY_NONCE_KEY)).toBe(false);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      type: "mirror:sync",
      data: {
        origin: "https://blog.example.com",
        pathname: "/api/v1/mirror/deploy-refresh",
        method: "POST",
        scope: "full",
        trackProgress: true,
      },
    });
    expect(operations.indexOf(`delete:${DEPLOY_NONCE_KEY}`)).toBeLessThan(
      operations.indexOf("queue:send"),
    );

    // Replay with the same nonce must fail with 401
    const replayRes = await app.fetch(
      new Request("https://blog.example.com/deploy-refresh", {
        method: "POST",
        headers: { [DEPLOY_NONCE_HEADER]: validNonce },
      }),
      env,
    );
    expect(replayRes.status).toBe(401);
    expect(replayRes.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBe("1");
    expect(queued).toHaveLength(1);
  });

  test("expired nonce fails 401 and deletes expired nonce from SITE_BUCKET", async () => {
    const app = createPublicMirrorRoutes();
    const { env, stored, queued } = createMockMirrorEnv();
    stored.set(
      DEPLOY_NONCE_KEY,
      JSON.stringify({ nonce: validNonce, expiresAt: Date.now() - 1000 }),
    );

    const res = await app.fetch(
      new Request("https://blog.example.com/deploy-refresh", {
        method: "POST",
        headers: { [DEPLOY_NONCE_HEADER]: validNonce },
      }),
      env,
    );
    expect(res.status).toBe(401);
    expect(res.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBe("1");
    expect(stored.has(DEPLOY_NONCE_KEY)).toBe(false);
    expect(queued).toHaveLength(0);
  });

  test("invalid nonce fails 401 without deleting unexpired nonce", async () => {
    const app = createPublicMirrorRoutes();
    const { env, stored, queued } = createMockMirrorEnv();
    stored.set(
      DEPLOY_NONCE_KEY,
      JSON.stringify({ nonce: validNonce, expiresAt: Date.now() + 60_000 }),
    );

    const res = await app.fetch(
      new Request("https://blog.example.com/deploy-refresh", {
        method: "POST",
        headers: { [DEPLOY_NONCE_HEADER]: wrongNonce },
      }),
      env,
    );
    expect(res.status).toBe(401);
    expect(res.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBe("1");
    expect(stored.has(DEPLOY_NONCE_KEY)).toBe(true);
    expect(queued).toHaveLength(0);
  });

  test("missing or malformed header fails 401", async () => {
    const app = createPublicMirrorRoutes();
    const { env, stored, queued } = createMockMirrorEnv();
    stored.set(
      DEPLOY_NONCE_KEY,
      JSON.stringify({ nonce: validNonce, expiresAt: Date.now() + 60_000 }),
    );

    const missingRes = await app.fetch(
      new Request("https://blog.example.com/deploy-refresh", { method: "POST" }),
      env,
    );
    expect(missingRes.status).toBe(401);
    expect(missingRes.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBe("1");

    const shortRes = await app.fetch(
      new Request("https://blog.example.com/deploy-refresh", {
        method: "POST",
        headers: { [DEPLOY_NONCE_HEADER]: "not-a-64-hex-nonce" },
      }),
      env,
    );
    expect(shortRes.status).toBe(401);
    expect(queued).toHaveLength(0);
  });

  test("triggerDeployMirrorRefreshIfNeeded attaches AbortSignal.timeout to all outbound fetches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rin-deploy-refresh-timeout-"));
    try {
      mkdirSync(join(dir, "assets"), { recursive: true });
      writeFileSync(join(dir, "assets", "app.js"), "console.log(1);");
      const seenSignals: Array<AbortSignal | undefined> = [];
      const res = await triggerDeployMirrorRefreshIfNeeded({
        clientDistDir: dir,
        bucketName: "rin-site",
        primaryDomain: "blog.example.com",
        accountId: "acc",
        apiToken: "tok",
        retryDelaysMs: [],
        fetchImpl: (async (url, init) => {
          seenSignals.push(init?.signal ?? undefined);
          const u = decodeURIComponent(String(url));
          if (u.endsWith(`/objects/${MANIFEST_KEY}`)) {
            return new Response(JSON.stringify({ keys: ["index.html"] }), { status: 200 });
          }
          if (u.endsWith(`/objects/${ASSETS_HASH_KEY}`)) {
            return new Response(JSON.stringify({ hash: "old" }), { status: 200 });
          }
          return new Response("{}", { status: 200 });
        }) as typeof fetch,
      });
      expect(res.action).toBe("refreshed");
      expect(seenSignals.length).toBeGreaterThanOrEqual(4);
      expect(seenSignals.every((s) => s instanceof AbortSignal)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("readClientManifestAssetHash matches computeAssetManifestHash bit-for-bit", async () => {
    const root = mkdtempSync(join(tmpdir(), "rin-manifest-hash-"));
    try {
      const clientDistDir = join(root, ".rin/dist/web/client");
      const genDir = join(root, ".rin/generated");
      mkdirSync(join(clientDistDir, ".vite"), { recursive: true });
      mkdirSync(genDir, { recursive: true });
      writeFileSync(
        join(genDir, "plugin-assets.json"),
        JSON.stringify({
          themes: { classic: "generated/styles/theme-classic.less" },
          modules: { comments: "generated/styles/plugin-comments.less" },
        }),
      );
      writeFileSync(
        join(clientDistDir, ".vite/manifest.json"),
        JSON.stringify({
          "generated/main.less": { file: "assets/main-NEW123.css" },
          "generated/styles/theme-classic.less": { file: "assets/theme-classic-NEW.css" },
          "generated/styles/plugin-comments.less": { file: "assets/plugin-comments-NEW.css" },
          "generated/islands-boot.ts": {
            file: "assets/islandsBoot-NEW.js",
            imports: ["_shared.js"],
          },
          "generated/enhancer.ts": { file: "assets/enhancer-NEW.js", imports: ["_shared.js"] },
          "_shared.js": { file: "assets/shared-NEW.js" },
        }),
      );
      const fromDisk = await readClientManifestAssetHash(clientDistDir);
      const fromManifest = await computeAssetManifestHash({
        mode: "prod",
        baseCss: "/assets/main-NEW123.css",
        themeCss: { classic: "/assets/theme-classic-NEW.css" },
        pluginCss: { comments: "/assets/plugin-comments-NEW.css" },
        islandsEntry: "/assets/islandsBoot-NEW.js",
        enhancerEntry: "/assets/enhancer-NEW.js",
        islandsPreloads: ["/assets/islandsBoot-NEW.js", "/assets/shared-NEW.js"],
        enhancerPreloads: ["/assets/enhancer-NEW.js", "/assets/shared-NEW.js"],
      });
      expect(fromDisk).toMatch(/^[0-9a-f]{64}$/);
      expect(fromDisk).toBe(fromManifest);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("POST /deploy-refresh returns 503 without consuming nonce on stale HTTP isolate, then accepts matching isolate", async () => {
    const oldManifest: WebAssetManifest = {
      mode: "prod",
      baseCss: "/assets/main-OLD.css",
      themeCss: {},
      islandsEntry: "/assets/islands-OLD.js",
      enhancerEntry: "/assets/enhancer-OLD.js",
      islandPreloads: {},
    };
    const newManifest: WebAssetManifest = {
      mode: "prod",
      baseCss: "/assets/main-NEW.css",
      themeCss: {},
      islandsEntry: "/assets/islands-NEW.js",
      enhancerEntry: "/assets/enhancer-NEW.js",
      islandPreloads: {},
    };
    const newHash = (await computeAssetManifestHash(newManifest))!;
    const app = createPublicMirrorRoutes();
    const { env, stored, queued } = createMockMirrorEnv();
    stored.set(
      DEPLOY_NONCE_KEY,
      JSON.stringify({ nonce: validNonce, expiresAt: Date.now() + 60_000 }),
    );

    setWorkerAssetManifestOverrideForTest(oldManifest);
    const staleRes = await app.fetch(
      new Request("https://blog.example.com/deploy-refresh", {
        method: "POST",
        headers: {
          [DEPLOY_NONCE_HEADER]: validNonce,
          [DEPLOY_ASSETS_HASH_HEADER]: newHash,
          [DEPLOY_FINGERPRINT_HEADER]: "fp-new",
        },
      }),
      env,
    );
    expect(staleRes.status).toBe(503);
    expect(stored.has(DEPLOY_NONCE_KEY)).toBe(true);
    expect(queued).toHaveLength(0);

    setWorkerAssetManifestOverrideForTest(newManifest);
    const okRes = await app.fetch(
      new Request("https://blog.example.com/deploy-refresh", {
        method: "POST",
        headers: {
          [DEPLOY_NONCE_HEADER]: validNonce,
          [DEPLOY_ASSETS_HASH_HEADER]: newHash,
          [DEPLOY_FINGERPRINT_HEADER]: "fp-new",
        },
      }),
      env,
    );
    expect(okRes.status).toBe(202);
    expect(stored.has(DEPLOY_NONCE_KEY)).toBe(false);
    expect(queued).toHaveLength(1);
    const msg = queued[0] as { data: Record<string, unknown> };
    expect(msg.data.expectedAssetsHash).toBe(newHash);
    expect(msg.data.deployAssetsFingerprint).toBe("fp-new");
  });

  test("split-brain queue defense defers stale mirror:sync, mirror:render-batch, and finalize isolates", async () => {
    const oldManifest: WebAssetManifest = {
      mode: "prod",
      baseCss: "/assets/main-OLD.css",
      themeCss: {},
      islandsEntry: "/assets/islands-OLD.js",
      enhancerEntry: "/assets/enhancer-OLD.js",
      islandPreloads: {},
    };
    const newManifest: WebAssetManifest = {
      mode: "prod",
      baseCss: "/assets/main-NEW.css",
      themeCss: {},
      islandsEntry: "/assets/islands-NEW.js",
      enhancerEntry: "/assets/enhancer-NEW.js",
      islandPreloads: {},
    };
    const newHash = (await computeAssetManifestHash(newManifest))!;
    const { env, stored } = createMockMirrorEnv();
    setWorkerAssetManifestOverrideForTest(oldManifest);

    // 1. mirror:sync message on stale isolate retries with 10s delay without failing or rendering
    const syncRetries: unknown[] = [];
    let syncAcked = false;
    await processMirrorSyncMessages(
      [
        {
          id: "m-sync-1",
          attempts: 1,
          body: {
            type: "mirror:sync",
            data: {
              origin: "https://blog.example.com",
              scope: "full",
              tier: "full",
              expectedAssetsHash: newHash,
              deployAssetsFingerprint: "fp-new",
            },
          },
          ack: () => {
            syncAcked = true;
          },
          retry: (opts?: { delaySeconds?: number }) => syncRetries.push(opts),
        } as unknown as Message<unknown>,
      ],
      env,
    );
    expect(syncAcked).toBe(false);
    expect(syncRetries).toEqual([{ delaySeconds: 10 }]);

    // 2. mirror:render-batch on stale isolate throws StaleWorkerAssetsError and handleMirrorQueueBatch retries w/ 10s delay
    await expect(
      processMirrorRenderBatch(env, {
        jobId: "job-sb",
        origin: "https://blog.example.com",
        chunkIndex: 0,
        totalChunks: 2,
        paths: ["/"],
        expectedAssetsHash: newHash,
      }),
    ).rejects.toBeInstanceOf(StaleWorkerAssetsError);

    const chunkRetries: unknown[] = [];
    let chunkAcked = false;
    await handleMirrorQueueBatch(
      {
        queue: "q",
        messages: [
          {
            id: "m-chunk-1",
            attempts: 1,
            body: {
              type: "mirror:render-batch",
              data: {
                jobId: "job-sb",
                origin: "https://blog.example.com",
                chunkIndex: 0,
                totalChunks: 2,
                paths: ["/"],
                expectedAssetsHash: newHash,
              },
            },
            ack: () => {
              chunkAcked = true;
            },
            retry: (opts?: { delaySeconds?: number }) => chunkRetries.push(opts),
          },
        ],
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as MessageBatch<unknown>,
      env,
      async () => ({ invalidated: false }),
    );
    expect(chunkAcked).toBe(false);
    expect(chunkRetries).toEqual([{ delaySeconds: 10 }]);

    // 3. processMirrorFinalize rejects stale isolate when plan carries expectedAssetsHash
    const jobId = "job-fin";
    stored.set(
      mirrorJobPlanKey(jobId),
      JSON.stringify({
        jobId,
        scope: "full",
        startedAt: "2026-12-23T12:00:00.000Z",
        epoch: 1,
        pathsToWrite: [],
        keysToDelete: [],
        writtenKeys: [],
        baseKeys: ["index.html"],
        totalChunks: 0,
        expectedAssetsHash: newHash,
        deployAssetsFingerprint: "fp-new",
      } satisfies MirrorJobPlan),
    );
    await expect(
      processMirrorFinalize(env, { jobId, origin: "https://blog.example.com" }),
    ).rejects.toBeInstanceOf(StaleWorkerAssetsError);
  });

  test("finalizeSmallMirrorPlan commits assetsHash only on clean full sync and status-cache detects stale assetsHash", async () => {
    const oldManifest: WebAssetManifest = {
      mode: "prod",
      baseCss: "/assets/main-OLD.css",
      themeCss: {},
      islandsEntry: "/assets/islands-OLD.js",
      enhancerEntry: "/assets/enhancer-OLD.js",
      islandPreloads: {},
    };
    const newManifest: WebAssetManifest = {
      mode: "prod",
      baseCss: "/assets/main-NEW.css",
      themeCss: {},
      islandsEntry: "/assets/islands-NEW.js",
      enhancerEntry: "/assets/enhancer-NEW.js",
      islandPreloads: {},
    };
    const oldHash = (await computeAssetManifestHash(oldManifest))!;
    const newHash = (await computeAssetManifestHash(newManifest))!;
    const { env, stored } = createMockMirrorEnv();
    const bucket = env.SITE_BUCKET as unknown as R2Bucket;

    setWorkerAssetManifestOverrideForTest(newManifest);

    // Partial failure MUST NOT advance manifest.assetsHash or ASSETS_HASH_KEY
    await finalizeSmallMirrorPlan(
      bucket,
      env,
      "https://blog.example.com",
      {
        scope: "full",
        epoch: 1,
        pathsToWrite: ["/"],
        keysToDelete: [],
        baseKeys: ["index.html"],
        prevKeys: ["index.html"],
        prevAssetsHash: oldHash,
        entryKeys: {},
        deployAssetsFingerprint: "fp-new",
      } as never,
      [],
      { startedAt: "2026-12-23T12:00:00.000Z", failedKeys: ["index.html"] },
    );
    expect(JSON.parse(stored.get(MANIFEST_KEY)!).assetsHash).toBe(oldHash);
    expect(stored.has(ASSETS_HASH_KEY)).toBe(false);

    // status-cache detects mismatch between summary.assetsHash (oldHash) and active worker (newHash)
    const staleSnap = await readMirrorStatusSnapshot(bucket, { bypassCache: true });
    expect(staleSnap.needsRebuild).toBe(true);

    // Clean full sync commits newHash to manifest, summary, and ASSETS_HASH_KEY
    await finalizeSmallMirrorPlan(
      bucket,
      env,
      "https://blog.example.com",
      {
        scope: "full",
        epoch: 1,
        pathsToWrite: ["/"],
        keysToDelete: [],
        baseKeys: ["index.html"],
        prevKeys: ["index.html"],
        prevAssetsHash: oldHash,
        entryKeys: {},
        deployAssetsFingerprint: "fp-new",
      } as never,
      ["index.html"],
      { startedAt: "2026-12-23T12:00:00.000Z", deployAssetsFingerprint: "fp-new" },
    );
    expect(JSON.parse(stored.get(MANIFEST_KEY)!).assetsHash).toBe(newHash);
    expect(JSON.parse(stored.get(SUMMARY_KEY)!).assetsHash).toBe(newHash);
    expect(JSON.parse(stored.get(ASSETS_HASH_KEY)!)).toMatchObject({
      hash: "fp-new",
      manifestHash: newHash,
    });

    const freshSnap = await readMirrorStatusSnapshot(bucket, { bypassCache: true });
    expect(freshSnap.needsRebuild).toBe(false);

    // Incremental deps sync preserves prevAssetsHash and never falsely clears staleness
    await finalizeSmallMirrorPlan(
      bucket,
      env,
      "https://blog.example.com",
      {
        scope: "deps",
        epoch: 1,
        pathsToWrite: ["/"],
        keysToDelete: [],
        baseKeys: ["index.html"],
        prevKeys: ["index.html"],
        prevAssetsHash: oldHash,
        entryKeys: {},
      },
      ["index.html"],
      { startedAt: "2026-12-23T12:00:00.000Z" },
    );
    expect(JSON.parse(stored.get(MANIFEST_KEY)!).assetsHash).toBe(oldHash);
  });
});
