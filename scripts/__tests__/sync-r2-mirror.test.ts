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
  ensureMirrorZoneRules,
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

  test("builds /api/*-only Worker routes and Free-Plan-compatible Zone Transform & Cache rules", () => {
    expect(buildMirrorWorkerRoutes(["blog.example.com"])).toEqual([
      { pattern: "blog.example.com/api/*", zone_name: "example.com" },
    ]);

    const transformRules = buildMirrorZoneTransformRules(["blog.example.com"]);
    expect(transformRules).toHaveLength(3);
    for (const rule of transformRules) {
      expect(rule.expression).not.toContain("matches");
      expect(rule.expression).toContain('http.host in {"blog.example.com"}');
    }

    const cacheRule = buildMirrorZoneCacheRule(["blog.example.com"]);
    expect(cacheRule.action).toBe("set_cache_settings");
    expect(cacheRule.expression).toContain('not starts_with(http.request.uri.path, "/api/")');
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
});
