import type { RinEnv } from "@rin/server";
import { buildServedCacheResponse, matchEdgePage, storeEdgePage } from "./lib/edge-cache.ts";

const STATIC_EXT_RE =
  /\.(css|js|mjs|ico|png|jpe?g|webp|avif|gif|svg|woff2?|ttf|map|txt|xml|json)$/i;
const LOCALIZED_FEED_RE = /^\/[a-z]{2}(?:-[a-z]{2})?\/(?:rss\.xml|atom\.xml|feed\.json)$/i;
const META_EXACT_PATHS = new Set([
  "/robots.txt",
  "/sitemap.xml",
  "/rss.xml",
  "/atom.xml",
  "/feed.json",
]);

function withImmutableHeader(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function serveEmbeddedAdmin(request: Request, env: RinEnv): Promise<Response> {
  if (env.RIN_DISABLE_EMBEDDED_ADMIN === "true" || !env.ASSETS) {
    return new Response("Not Found", { status: 404 });
  }

  const url = new URL(request.url);
  if (url.pathname === "/admin") {
    return Response.redirect(`${url.origin}/admin/`, 302);
  }

  const directAsset = await env.ASSETS.fetch(request);
  if (directAsset.status !== 404) {
    if (url.pathname.startsWith("/admin/assets/") || url.pathname === "/admin/favicon.svg") {
      return withImmutableHeader(directAsset);
    }
    return directAsset;
  }

  if (!/\.\w+$/.test(url.pathname)) {
    const spaFallback = await env.ASSETS.fetch(
      new Request(new URL("/admin/index.html", url.origin), request),
    );
    if (spaFallback.status !== 404) {
      return spaFallback;
    }
  }

  return new Response("Not Found", { status: 404 });
}

async function renderAndStoreHtml(
  request: Request,
  env: RinEnv,
  ctx: ExecutionContext | undefined,
  waitUntilFn: ((p: Promise<unknown>) => void) | undefined,
): Promise<Response> {
  const { handleSsrRequest } = await import("./ssr/render-page.tsx");
  const res = await handleSsrRequest(request, env, ctx);
  const contentType = res.headers.get("content-type") ?? "";
  const cacheControl = res.headers.get("cache-control") ?? "";
  if (
    res.status === 200 &&
    contentType.includes("text/html") &&
    !cacheControl.includes("no-store")
  ) {
    return storeEdgePage(request.url, res, waitUntilFn);
  }
  return res;
}

let analyticsApp: {
  fetch: (req: Request, env: RinEnv, ctx?: ExecutionContext) => Promise<Response> | Response;
} | null = null;

async function handleAnalyticsRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  if (!analyticsApp) {
    const { createPublicAnalyticsApp } = await import("@rin/server/analytics");
    analyticsApp = createPublicAnalyticsApp();
  }
  return analyticsApp.fetch(request, env, ctx);
}

export default {
  async fetch(request: Request, env: RinEnv, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/__rin_meta" || pathname.startsWith("/__rin_meta/")) {
      return new Response("Not Found", { status: 404 });
    }

    if (pathname === "/admin" || pathname.startsWith("/admin/")) {
      return serveEmbeddedAdmin(request, env);
    }

    if (pathname.startsWith("/api/v1/analytics/")) {
      return handleAnalyticsRequest(request, env, ctx);
    }

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      const { handleApiRequest } = await import("./handlers/api.ts");
      return handleApiRequest(request, env, ctx);
    }

    if (
      META_EXACT_PATHS.has(pathname) ||
      pathname.startsWith("/blob/") ||
      LOCALIZED_FEED_RE.test(pathname)
    ) {
      const { handleMetaRequest } = await import("./handlers/meta.ts");
      return handleMetaRequest(request, env, ctx);
    }

    if (pathname.startsWith("/assets/") || STATIC_EXT_RE.test(pathname)) {
      if (env.ASSETS) {
        const asset = await env.ASSETS.fetch(request);
        if (asset.status !== 404) {
          if (
            pathname.startsWith("/assets/") ||
            pathname === "/favicon.svg" ||
            pathname === "/favicon.ico"
          ) {
            return withImmutableHeader(asset);
          }
          return asset;
        }
      }
      if (pathname === "/favicon.ico") {
        const { handleMetaRequest } = await import("./handlers/meta.ts");
        return handleMetaRequest(request, env, ctx);
      }
      return new Response("Not Found", { status: 404 });
    }

    const waitUntilFn =
      ctx && typeof ctx.waitUntil === "function"
        ? (p: Promise<unknown>) => ctx.waitUntil(p)
        : undefined;

    if (request.method === "GET") {
      const hit = await matchEdgePage(request.url);
      if (hit?.fresh) {
        return buildServedCacheResponse(hit.response, "HIT");
      }
      if (hit && !hit.fresh) {
        waitUntilFn?.(renderAndStoreHtml(request, env, ctx, waitUntilFn));
        return buildServedCacheResponse(hit.response, "STALE");
      }
      return renderAndStoreHtml(request, env, ctx, waitUntilFn);
    }

    const { handleSsrRequest } = await import("./ssr/render-page.tsx");
    return handleSsrRequest(request, env, ctx);
  },

  async scheduled(controller: ScheduledController, env: RinEnv, ctx: ExecutionContext) {
    const { handleScheduled } = await import("./handlers/background.ts");
    return handleScheduled(controller, env, ctx);
  },

  async queue(batch: MessageBatch<unknown>, env: RinEnv, ctx: ExecutionContext) {
    const { handleQueue } = await import("./handlers/background.ts");
    return handleQueue(batch, env, ctx);
  },
} satisfies ExportedHandler<RinEnv>;
