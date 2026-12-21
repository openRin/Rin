import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { DEFAULT_R2_CACHE_CONFIG, type R2CacheConfig } from "@openrin/contracts";
import type { RinEnv } from "@openrin/server";
import * as webHostMod from "@openrin/web-host";
import { buildCorePaths, FEED_OR_META_PATH_RE, publicPathToR2Key } from "../mirror/paths.ts";
import { renderPathToR2 } from "../mirror/render.ts";

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

function createCapturingBucket() {
  const puts = new Map<string, R2PutOptions | undefined>();
  const bucket = {
    put: async (key: string, _body: unknown, opts?: R2PutOptions) => {
      puts.set(key, opts);
      return null;
    },
  } as unknown as R2Bucket;
  return { bucket, puts };
}

function createStubEnv(): RinEnv {
  return {
    DB: { prepare: () => ({}), batch: async () => [] } as unknown as D1Database,
    SITE_ORIGIN: "https://blog.example.com",
  } as unknown as RinEnv;
}

describe("renderPathToR2 HTML Cache-Control normalization", () => {
  test("emits explicit no-cache, max-age=0, must-revalidate for default HTML policy", async () => {
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(
      async () =>
        new Response("<html>ok</html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    );
    spies.push(ssrSpy);

    const { bucket, puts } = createCapturingBucket();
    const key = await renderPathToR2(
      bucket,
      createStubEnv(),
      "https://blog.example.com",
      "/post/hello",
    );

    expect(key).toBe("post/hello/index.html");
    const httpMetadata = puts.get("post/hello/index.html")?.httpMetadata as
      | R2HTTPMetadata
      | undefined;
    expect(httpMetadata?.cacheControl).toBe("no-cache, max-age=0, must-revalidate");
  });

  test("inserts max-age=0, must-revalidate right after no-cache for revalidate HTML policy", async () => {
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(
      async () =>
        new Response("<html>ok</html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    );
    spies.push(ssrSpy);

    const { bucket, puts } = createCapturingBucket();
    const plainRevalidate: R2CacheConfig = {
      ...DEFAULT_R2_CACHE_CONFIG,
      html: { policy: "revalidate" },
    };
    await renderPathToR2(
      bucket,
      createStubEnv(),
      "https://blog.example.com",
      "/",
      undefined,
      plainRevalidate,
    );
    expect((puts.get("index.html")?.httpMetadata as R2HTTPMetadata | undefined)?.cacheControl).toBe(
      "public, no-cache, max-age=0, must-revalidate",
    );

    const edgeRevalidate: R2CacheConfig = {
      ...DEFAULT_R2_CACHE_CONFIG,
      html: { policy: "revalidate", sMaxAge: 3600, staleWhileRevalidate: 60 },
    };
    await renderPathToR2(
      bucket,
      createStubEnv(),
      "https://blog.example.com",
      "/archives",
      undefined,
      edgeRevalidate,
    );
    expect(
      (puts.get("archives/index.html")?.httpMetadata as R2HTTPMetadata | undefined)?.cacheControl,
    ).toBe(
      "public, no-cache, max-age=0, must-revalidate, s-maxage=3600, stale-while-revalidate=60",
    );
  });

  test("leaves non-revalidation HTML policies, feeds, and robots.txt unchanged", async () => {
    const ssrSpy = spyOn(webHostMod, "handleSsrRequest").mockImplementation(
      async () =>
        new Response("<html>ok</html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    );
    const metaSpy = spyOn(webHostMod, "handleMetaRequest").mockImplementation(
      async () =>
        new Response("User-agent: *", {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }),
    );
    spies.push(ssrSpy, metaSpy);

    const { bucket, puts } = createCapturingBucket();
    const publicHtml: R2CacheConfig = {
      ...DEFAULT_R2_CACHE_CONFIG,
      html: { policy: "public", maxAge: 120 },
    };
    await renderPathToR2(
      bucket,
      createStubEnv(),
      "https://blog.example.com",
      "/about",
      undefined,
      publicHtml,
    );
    await renderPathToR2(
      bucket,
      createStubEnv(),
      "https://blog.example.com",
      "/sitemap.xml",
      undefined,
      publicHtml,
    );
    await renderPathToR2(
      bucket,
      createStubEnv(),
      "https://blog.example.com",
      "/robots.txt",
      undefined,
      publicHtml,
    );

    expect(
      (puts.get("about/index.html")?.httpMetadata as R2HTTPMetadata | undefined)?.cacheControl,
    ).toBe("public, max-age=120");
    expect(
      (puts.get("sitemap.xml")?.httpMetadata as R2HTTPMetadata | undefined)?.cacheControl,
    ).toBe("public, max-age=300, s-maxage=600");
    expect((puts.get("robots.txt")?.httpMetadata as R2HTTPMetadata | undefined)?.cacheControl).toBe(
      "public, max-age=86400",
    );
  });

  test("includes /sitemap.xsl in core paths and mirrors it with xslt+xml content type and 24h cache", async () => {
    expect(buildCorePaths(["zh-CN"], "zh-CN", 1, 10, {})).toContain("/sitemap.xsl");
    expect(FEED_OR_META_PATH_RE.test("/sitemap.xsl")).toBe(true);
    expect(publicPathToR2Key("/sitemap.xsl")).toBe("sitemap.xsl");

    const metaSpy = spyOn(webHostMod, "handleMetaRequest").mockImplementation(
      async () =>
        new Response("<xsl:stylesheet />", {
          status: 200,
        }),
    );
    spies.push(metaSpy);

    const { bucket, puts } = createCapturingBucket();
    const key = await renderPathToR2(
      bucket,
      createStubEnv(),
      "https://blog.example.com",
      "/sitemap.xsl",
    );

    expect(key).toBe("sitemap.xsl");
    const meta = puts.get("sitemap.xsl")?.httpMetadata as R2HTTPMetadata | undefined;
    expect(meta?.contentType).toBe("application/xslt+xml; charset=utf-8");
    expect(meta?.cacheControl).toBe("public, max-age=86400");
  });
});
