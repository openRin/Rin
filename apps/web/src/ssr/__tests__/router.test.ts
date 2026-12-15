import { describe, expect, test } from "bun:test";
import type { RinEnv } from "@openrin/server";
import {
  anyOf,
  dispatchWorkerRoutes,
  exact,
  fallback,
  pattern,
  prefix,
  type WorkerContext,
  type WorkerRoute,
} from "../../lib/router.ts";

function makeCtx(pathname: string): WorkerContext {
  const url = new URL(`https://rin.example${pathname}`);
  return {
    request: new Request(url.toString()),
    url,
    pathname,
    env: {} as RinEnv,
  };
}

describe("Worker declarative router", () => {
  test("exact, prefix, pattern, anyOf, and fallback matchers behave accurately", () => {
    const isApi = prefix("/api");
    expect(isApi(makeCtx("/api"))).toBe(true);
    expect(isApi(makeCtx("/api/v1/health"))).toBe(true);
    expect(isApi(makeCtx("/apiv2"))).toBe(false);

    const isAnalytics = prefix("/api/v1/analytics/");
    expect(isAnalytics(makeCtx("/api/v1/analytics/visit"))).toBe(true);
    expect(isAnalytics(makeCtx("/api/v1/analytics"))).toBe(false);

    const isMeta = anyOf(exact("/robots.txt", "/sitemap.xml"), pattern(/^\/en\/rss\.xml$/));
    expect(isMeta(makeCtx("/robots.txt"))).toBe(true);
    expect(isMeta(makeCtx("/en/rss.xml"))).toBe(true);
    expect(isMeta(makeCtx("/post/hello"))).toBe(false);
  });

  test("dispatchWorkerRoutes picks first matching route in declaration order", async () => {
    const routes: WorkerRoute[] = [
      {
        name: "analytics",
        match: prefix("/api/v1/analytics/"),
        handle: () => new Response("analytics"),
      },
      {
        name: "api",
        match: prefix("/api"),
        handle: () => new Response("api"),
      },
      {
        name: "ssr",
        match: fallback(),
        handle: () => new Response("ssr"),
      },
    ];

    expect(
      await (await dispatchWorkerRoutes(routes, makeCtx("/api/v1/analytics/visit"))).text(),
    ).toBe("analytics");
    expect(await (await dispatchWorkerRoutes(routes, makeCtx("/api/v1/site"))).text()).toBe("api");
    expect(await (await dispatchWorkerRoutes(routes, makeCtx("/post/hello"))).text()).toBe("ssr");
  });
});
