import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  assertDistinctMirrorBucket,
  buildMirrorWorkerRoutes,
  buildMirrorZoneCacheRule,
  buildMirrorZoneTransformRules,
  collectMirrorAssetFiles,
  ensureMirrorBootstrapIndex,
  ensureMirrorZoneRules,
  ensureR2Bucket,
  ensureR2CustomDomain,
  resolveMirrorConfig,
  resolveZoneForDomain,
  uploadMirrorAssets,
} from "../sync-r2-mirror.ts";

describe("sync-r2-mirror helpers", () => {
  test("collectMirrorAssetFiles skips internal files and assigns cache headers", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "rin-mirror-"));
    try {
      mkdirSync(resolve(dir, "assets"), { recursive: true });
      mkdirSync(resolve(dir, "admin/assets"), { recursive: true });
      mkdirSync(resolve(dir, ".vite"), { recursive: true });
      writeFileSync(resolve(dir, "_headers"), "/assets/*");
      writeFileSync(resolve(dir, ".assetsignore"), "_worker.js");
      writeFileSync(resolve(dir, ".vite/manifest.json"), "{}");
      writeFileSync(resolve(dir, "assets/main-123.js"), "console.log(1)");
      writeFileSync(resolve(dir, "admin/index.html"), "<html></html>");
      writeFileSync(resolve(dir, "admin/assets/app-456.css"), "body{}");

      const files = collectMirrorAssetFiles(dir);
      expect(files.map((f) => f.key)).toEqual([
        "admin/assets/app-456.css",
        "admin/index.html",
        "assets/main-123.js",
      ]);
      expect(files[0]?.cacheControl).toBe("public, max-age=31536000, immutable");
      expect(files[1]?.cacheControl).toBe("no-cache, must-revalidate");
      expect(files[2]?.contentType).toBe("application/javascript; charset=utf-8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("builds /api/* + /blob/* Worker routes and Free-Plan-compatible Zone Transform & Cache rules", () => {
    expect(buildMirrorWorkerRoutes(["blog.example.com"])).toEqual([
      { pattern: "blog.example.com/api/*", zone_name: "example.com" },
      { pattern: "blog.example.com/blob/*", zone_name: "example.com" },
    ]);

    const transformRules = buildMirrorZoneTransformRules(["blog.example.com"]);
    expect(transformRules).toHaveLength(3);
    for (const rule of transformRules) {
      expect(rule.expression).not.toContain("matches");
      expect(rule.expression).toContain('http.host in {"blog.example.com"}');
    }
    expect(transformRules[1]?.expression).toContain(
      'not starts_with(http.request.uri.path, "/admin/")',
    );
    expect(transformRules[1]?.expression).toContain(
      'not starts_with(http.request.uri.path, "/blob/")',
    );
    expect(transformRules[2]?.expression).toContain(
      'not starts_with(http.request.uri.path, "/blob/")',
    );

    const cacheRule = buildMirrorZoneCacheRule(["blog.example.com"]);
    expect(cacheRule.action).toBe("set_cache_settings");
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/api/")');
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/blob/")');
    expect(cacheRule.action_parameters.edge_ttl).toEqual({
      mode: "respect_origin",
      status_code_ttl: [{ status_code_range: { from: 400, to: 599 }, value: 0 }],
    });
  });

  test("ensureMirrorZoneRules preserves unrelated user rules idempotently", async () => {
    const putBodies: Array<{ url: string; rules: Array<{ description: string }> }> = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      if (!init?.method || init.method === "GET") {
        return new Response(
          JSON.stringify({
            success: true,
            result: {
              rules: [
                { description: "User custom rule", expression: "true", action: "rewrite" },
                { description: "[rin-mirror] Old rule", expression: "true", action: "rewrite" },
              ],
            },
          }),
          { status: 200 },
        );
      }
      const body = JSON.parse(String(init.body)) as { rules: Array<{ description: string }> };
      putBodies.push({ url, rules: body.rules });
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as unknown as typeof fetch;

    await ensureMirrorZoneRules({
      zoneId: "zone-1",
      apiToken: "tok-1",
      domains: ["blog.example.com"],
      fetchImpl: fakeFetch,
    });

    expect(putBodies).toHaveLength(2);
    expect(putBodies[0]?.rules.map((r) => r.description)).toEqual([
      "User custom rule",
      "[rin-mirror] Admin SPA index rewrite",
      "[rin-mirror] Trailing slash index.html rewrite",
      "[rin-mirror] Clean URL index.html rewrite",
    ]);
    expect(putBodies[1]?.rules.map((r) => r.description)).toEqual([
      "User custom rule",
      "[rin-mirror] Cache static R2 mirror HTML and assets",
    ]);
  });

  test("assertDistinctMirrorBucket blocks shared bucket names and allows isolated buckets", () => {
    expect(() =>
      assertDistinctMirrorBucket([
        { binding: "MEDIA_BUCKET", bucket_name: "rin-shared" },
        { binding: "SITE_BUCKET", bucket_name: "RIN-SHARED" },
      ]),
    ).toThrow(/R2 bucket isolation error/);

    expect(() =>
      assertDistinctMirrorBucket([
        { binding: "MEDIA_BUCKET", bucket_name: "rin-media" },
        { binding: "SITE_BUCKET", bucket_name: "rin-site" },
      ]),
    ).not.toThrow();

    expect(() =>
      assertDistinctMirrorBucket([{ binding: "MEDIA_BUCKET", bucket_name: "rin-media" }]),
    ).not.toThrow();
  });

  test("resolveMirrorConfig derives bucket from 1-param SITE_DOMAIN and normalizes URLs", () => {
    expect(resolveMirrorConfig({ SITE_DOMAIN: "https://Blog.Example.com/" }, "rin-next")).toEqual({
      mirrorDomains: ["blog.example.com"],
      siteBucketName: "rin-next-site",
    });

    expect(
      resolveMirrorConfig({ SITE_DOMAIN: "blog.example.com" }, "rin-next", [
        { type: "r2_bucket", name: "SITE_BUCKET", bucket_name: "custom-existing-site" },
      ]),
    ).toEqual({
      mirrorDomains: ["blog.example.com"],
      siteBucketName: "custom-existing-site",
    });

    expect(
      resolveMirrorConfig({ WORKER_MIRROR_DOMAINS: "a.example.com, b.example.com" }, "myblog"),
    ).toEqual({
      mirrorDomains: ["a.example.com", "b.example.com"],
      siteBucketName: "myblog-site",
    });

    expect(resolveMirrorConfig({}, "rin-next")).toEqual({
      mirrorDomains: [],
      siteBucketName: null,
    });
  });

  test("CF R2 provisioning helpers resolve zones, create buckets, attach custom domains, and seed bootstrap index", async () => {
    // 1. resolveZoneForDomain walks subdomain -> apex
    const zoneFetch = (async (url: string) => {
      if (url.includes("name=blog.example.com")) {
        return new Response(JSON.stringify({ success: true, result: [] }), { status: 200 });
      }
      if (url.includes("name=example.com")) {
        return new Response(
          JSON.stringify({ success: true, result: [{ id: "z-123", name: "example.com" }] }),
          { status: 200 },
        );
      }
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    expect(
      await resolveZoneForDomain({
        domain: "blog.example.com",
        apiToken: "tok",
        fetchImpl: zoneFetch,
      }),
    ).toEqual({ zoneId: "z-123", zoneName: "example.com" });

    // 2. ensureR2Bucket handles 201, 409, and 403 gracefully
    expect(
      await ensureR2Bucket({
        accountId: "acc",
        apiToken: "tok",
        bucketName: "b1",
        fetchImpl: (async () => new Response("{}", { status: 201 })) as unknown as typeof fetch,
      }),
    ).toEqual({ ok: true, created: true });
    expect(
      await ensureR2Bucket({
        accountId: "acc",
        apiToken: "tok",
        bucketName: "b1",
        fetchImpl: (async () => new Response("{}", { status: 409 })) as unknown as typeof fetch,
      }),
    ).toEqual({ ok: true, created: false });
    expect(
      await ensureR2Bucket({
        accountId: "acc",
        apiToken: "tok",
        bucketName: "b1",
        fetchImpl: (async () => new Response("{}", { status: 403 })) as unknown as typeof fetch,
      }),
    ).toEqual({ ok: false, skippedReason: "HTTP 403 (insufficient R2 permission)" });

    // 3. ensureR2CustomDomain verifies existing R2 attachment, migrates Worker Custom Domain on 409, and rejects unknown 409s
    expect(
      await ensureR2CustomDomain({
        accountId: "acc",
        apiToken: "tok",
        bucketName: "b1",
        domain: "blog.example.com",
        zoneId: "z-123",
        fetchImpl: (async (_url: string, init?: RequestInit) => {
          if (init?.method === "GET") return new Response("{}", { status: 200 });
          throw new Error("POST should not be called when already attached to R2");
        }) as unknown as typeof fetch,
      }),
    ).toEqual({ ok: true, created: false });

    expect(
      await ensureR2CustomDomain({
        accountId: "acc",
        apiToken: "tok",
        bucketName: "b1",
        domain: "blog.example.com",
        zoneId: "z-123",
        fetchImpl: (async (_url: string, init?: RequestInit) => {
          if (init?.method === "GET") return new Response("{}", { status: 404 });
          return new Response("{}", { status: 200 });
        }) as unknown as typeof fetch,
      }),
    ).toEqual({ ok: true, created: true });

    let postAttempts = 0;
    let deletedWorkerDomain = false;
    expect(
      await ensureR2CustomDomain({
        accountId: "acc",
        apiToken: "tok",
        bucketName: "b1",
        domain: "blog.example.com",
        zoneId: "z-123",
        workerName: "rin-next",
        fetchImpl: (async (url: string, init?: RequestInit) => {
          if (init?.method === "GET" && url.includes("/r2/buckets/")) {
            return new Response("{}", { status: 404 });
          }
          if (init?.method === "GET" && url.includes("/workers/domains/records")) {
            return new Response(
              JSON.stringify({
                result: [{ id: "dom-1", hostname: "blog.example.com", service: "rin-next" }],
              }),
              { status: 200 },
            );
          }
          if (init?.method === "DELETE" && url.endsWith("/workers/domains/records/dom-1")) {
            deletedWorkerDomain = true;
            return new Response("{}", { status: 200 });
          }
          if (init?.method === "POST") {
            postAttempts += 1;
            return new Response("{}", { status: postAttempts === 1 ? 409 : 201 });
          }
          return new Response("{}", { status: 500 });
        }) as unknown as typeof fetch,
      }),
    ).toEqual({ ok: true, created: true });
    expect(deletedWorkerDomain).toBe(true);
    expect(postAttempts).toBe(2);

    const conflictFail = await ensureR2CustomDomain({
      accountId: "acc",
      apiToken: "tok",
      bucketName: "b1",
      domain: "blog.example.com",
      zoneId: "z-123",
      fetchImpl: (async (url: string, init?: RequestInit) => {
        if (init?.method === "GET" && url.includes("/r2/buckets/")) {
          return new Response("{}", { status: 404 });
        }
        if (init?.method === "GET" && url.includes("/workers/domains/records")) {
          return new Response(JSON.stringify({ result: [] }), { status: 200 });
        }
        return new Response("{}", { status: 409 });
      }) as unknown as typeof fetch,
    });
    expect(conflictFail.ok).toBe(false);

    // 4. ensureMirrorBootstrapIndex writes redirect on 404 and skips on 200
    let putCalled = false;
    const bootstrap404Fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.method === "GET") return new Response(null, { status: 404 });
      putCalled = true;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    expect(
      await ensureMirrorBootstrapIndex({
        accountId: "acc",
        apiToken: "tok",
        bucketName: "b1",
        fetchImpl: bootstrap404Fetch,
      }),
    ).toBe(true);
    expect(putCalled).toBe(true);

    expect(
      await ensureMirrorBootstrapIndex({
        accountId: "acc",
        apiToken: "tok",
        bucketName: "b1",
        fetchImpl: (async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
      }),
    ).toBe(false);

    // 5. Wrangler CLI fallbacks when API token/accountId are omitted
    const bucketCreated = await ensureR2Bucket({
      bucketName: "b1",
      spawnImpl: (() => ({ status: 0, stdout: "Created", stderr: "" })) as never,
    });
    expect(bucketCreated).toEqual({ ok: true, created: true });

    const bucketExists = await ensureR2Bucket({
      bucketName: "b1",
      spawnImpl: (() => ({ status: 1, stdout: "", stderr: "Bucket already exists" })) as never,
    });
    expect(bucketExists).toEqual({ ok: true, created: false });

    const domainAdded = await ensureR2CustomDomain({
      bucketName: "b1",
      domain: "blog.example.com",
      zoneId: "z-123",
      spawnImpl: (() => ({ status: 0, stdout: "Added", stderr: "" })) as never,
    });
    expect(domainAdded).toEqual({ ok: true, created: true });

    const domainMissingZone = await ensureR2CustomDomain({
      bucketName: "b1",
      domain: "blog.example.com",
    });
    expect(domainMissingZone.ok).toBe(false);

    const bootstrapCalls: string[][] = [];
    const bootstrappedViaCli = await ensureMirrorBootstrapIndex({
      bucketName: "b1",
      spawnImpl: ((_cmd: string, args: string[]) => {
        bootstrapCalls.push(args);
        if (args.includes("get")) {
          return { status: 1, stdout: "", stderr: "The specified key does not exist." };
        }
        return { status: 0, stdout: "Put", stderr: "" };
      }) as never,
    });
    expect(bootstrappedViaCli).toBe(true);
    expect(bootstrapCalls.length).toBe(2);
  });

  test("uploadMirrorAssets retries transient 503/429/network errors, skips retry on 403, and fails after exhausting retries", async () => {
    const dir = mkdtempSync(resolve(tmpdir(), "rin-mirror-upload-"));
    try {
      mkdirSync(resolve(dir, "admin/assets"), { recursive: true });
      writeFileSync(resolve(dir, "admin/assets/railroad.js"), "console.log(1)");

      // 1. Recovers after 503, 429 (with Retry-After), and a thrown network error
      let attempts = 0;
      const retryFetch = (async () => {
        attempts += 1;
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        if (attempts === 2) {
          return new Response("rate limited", {
            status: 429,
            headers: { "Retry-After": "0.001" },
          });
        }
        if (attempts === 3) throw new Error("socket reset");
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch;

      const uploaded = await uploadMirrorAssets({
        clientDistDir: dir,
        bucketName: "rin-site",
        accountId: "acc-1",
        apiToken: "tok-1",
        root: dir,
        fetchImpl: retryFetch,
        maxRetries: 4,
        retryBaseDelayMs: 1,
      });
      expect(uploaded).toBe(1);
      expect(attempts).toBe(4);

      // 2. Non-retryable 403 fails immediately without retrying
      let forbiddenAttempts = 0;
      await expect(
        uploadMirrorAssets({
          clientDistDir: dir,
          bucketName: "rin-site",
          accountId: "acc-1",
          apiToken: "tok-1",
          root: dir,
          fetchImpl: (async () => {
            forbiddenAttempts += 1;
            return new Response("forbidden", { status: 403 });
          }) as unknown as typeof fetch,
          maxRetries: 4,
          retryBaseDelayMs: 1,
        }),
      ).rejects.toThrow(/admin\/assets\/railroad\.js \(403\)/);
      expect(forbiddenAttempts).toBe(1);

      // 3. Exhausting retries on persistent 503 throws clear error
      let exhaustedAttempts = 0;
      await expect(
        uploadMirrorAssets({
          clientDistDir: dir,
          bucketName: "rin-site",
          accountId: "acc-1",
          apiToken: "tok-1",
          root: dir,
          fetchImpl: (async () => {
            exhaustedAttempts += 1;
            return new Response("service unavailable", { status: 503 });
          }) as unknown as typeof fetch,
          maxRetries: 2,
          retryBaseDelayMs: 1,
        }),
      ).rejects.toThrow(/admin\/assets\/railroad\.js \(503\)/);
      expect(exhaustedAttempts).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
