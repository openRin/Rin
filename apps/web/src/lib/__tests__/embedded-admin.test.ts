import { describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import worker from "../../worker.ts";

describe("Embedded Admin SPA fallback", () => {
  test("serves /admin/modules?gh_app=created with 200 SPA HTML instead of 307 /admin/index.html redirect", async () => {
    const env = {
      DB: {} as D1Database,
      ASSETS: {
        async fetch(input: RequestInfo | URL) {
          const url = new URL(
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
          );
          if (url.pathname === "/admin/index.html") {
            return new Response(null, { status: 307, headers: { Location: "/admin/" } });
          }
          if (url.pathname === "/admin/") {
            return new Response("<!doctype html><html><body>Admin SPA</body></html>", {
              status: 200,
              headers: { "Content-Type": "text/html; charset=utf-8" },
            });
          }
          if (url.pathname === "/admin/assets/app.js") {
            return new Response("console.log('admin')", {
              status: 200,
              headers: { "Content-Type": "application/javascript" },
            });
          }
          return new Response("Not Found", { status: 404 });
        },
      } as Fetcher,
    } satisfies RinEnv;

    const res = await worker.fetch(
      new Request("https://rin.example/admin/modules?gh_app=created"),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-cache, must-revalidate");
    expect(await res.text()).toContain("Admin SPA");

    const indexRes = await worker.fetch(
      new Request("https://rin.example/admin/"),
      env,
      {} as ExecutionContext,
    );
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("Cache-Control")).toBe("no-cache, must-revalidate");

    const assetRes = await worker.fetch(
      new Request("https://rin.example/admin/assets/app.js"),
      env,
      {} as ExecutionContext,
    );
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");

    const dottedAdminRes = await worker.fetch(
      new Request("https://rin.example/admin/entries/v1.0.0"),
      env,
      {} as ExecutionContext,
    );
    expect(dottedAdminRes.status).toBe(200);
    expect(await dottedAdminRes.text()).toContain("Admin SPA");

    const missingBuildAsset = await worker.fetch(
      new Request("https://rin.example/assets/missing.js"),
      env,
      {} as ExecutionContext,
    );
    expect(missingBuildAsset.status).toBe(404);
  });

  test("falls back to SSR for non-asset dotted routes like /tags/node.js", async () => {
    let ssrCalled = false;
    const env = {
      DB: {
        prepare() {
          ssrCalled = true;
          throw new Error("stop-after-ssr-dispatch");
        },
      } as unknown as D1Database,
      ASSETS: {
        async fetch() {
          return new Response("Not Found", { status: 404 });
        },
      } as unknown as Fetcher,
    } satisfies RinEnv;

    try {
      await worker.fetch(
        new Request("https://rin.example/tags/node.js"),
        env,
        {} as ExecutionContext,
      );
    } catch {
      // Expected sentinel throw from mock DB inside SSR
    }
    expect(ssrCalled).toBe(true);
  });

  test("injectFaviconIntoAdminHtml replaces data:, icon link and preserves empty when unset", async () => {
    const { injectFaviconIntoAdminHtml } = await import("../admin-html.ts");
    const baseHtml = '<html><head><link rel="icon" href="data:," /></head><body></body></html>';

    expect(injectFaviconIntoAdminHtml(baseHtml, "")).toBe(baseHtml);

    const injected = injectFaviconIntoAdminHtml(baseHtml, "/blob/uploads/fav.webp");
    expect(injected).toContain(
      '<link rel="icon" href="/blob/uploads/fav.webp" type="image/webp" />',
    );
    expect(injected).toContain('<link rel="apple-touch-icon" href="/blob/uploads/fav.webp" />');
    expect(injected).not.toContain('href="data:,"');
  });
});
