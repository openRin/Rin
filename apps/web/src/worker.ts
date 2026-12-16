import type { RinEnv } from "@openrin/server";
import { buildServedCacheResponse, matchEdgePage, storeEdgePage } from "./lib/edge-cache.ts";
import {
  anyOf,
  dispatchWorkerRoutes,
  exact,
  fallback,
  pattern,
  prefix,
  type WorkerContext,
  type WorkerRoute,
} from "./lib/router.ts";

const STATIC_EXT_RE =
  /\.(css|js|mjs|ico|png|jpe?g|webp|avif|gif|svg|woff2?|ttf|map|txt|xml|json)$/i;
const LOCALIZED_FEED_RE = /^\/[a-z]{2}(?:-[a-z]{2})?\/(?:rss\.xml|atom\.xml|feed\.json)$/i;
const META_EXACT_PATHS = [
  "/robots.txt",
  "/sitemap.xml",
  "/rss.xml",
  "/atom.xml",
  "/feed.json",
  "/favicon.ico",
  "/favicon.png",
  "/apple-touch-icon.png",
];

function withImmutableHeader(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function withNoCacheHeader(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-cache, must-revalidate");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function serveEmbeddedAdmin({ request, url, env }: WorkerContext): Promise<Response> {
  if (env.RIN_DISABLE_EMBEDDED_ADMIN === "true" || !env.ASSETS) {
    return new Response("Not Found", { status: 404 });
  }

  if (url.pathname === "/admin") {
    return Response.redirect(`${url.origin}/admin/`, 302);
  }

  const directAsset = await env.ASSETS.fetch(request);
  if (directAsset.status !== 404) {
    if (url.pathname.startsWith("/admin/assets/")) {
      return withImmutableHeader(directAsset);
    }
    if (directAsset.headers.get("content-type")?.includes("text/html")) {
      return withNoCacheHeader(directAsset);
    }
    return directAsset;
  }

  if (!url.pathname.startsWith("/admin/assets/")) {
    const spaIndex = await env.ASSETS.fetch(new Request(new URL("/admin/", url.origin), request));
    if (spaIndex.status >= 200 && spaIndex.status < 300) {
      return withNoCacheHeader(spaIndex);
    }
  }

  return new Response("Not Found", { status: 404 });
}

function hasD1BookmarkCookie(request: Request): boolean {
  const cookie = request.headers.get("cookie") ?? "";
  return /(?:^|;\s*)rin_d1_bm=/.test(cookie);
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
    env.RIN_DISABLE_EDGE_CACHE !== "true" &&
    res.status === 200 &&
    contentType.includes("text/html") &&
    !cacheControl.includes("no-store")
  ) {
    return storeEdgePage(request.url, res, waitUntilFn, env, request);
  }
  return res;
}

let analyticsApp: {
  fetch: (req: Request, env: RinEnv, ctx?: ExecutionContext) => Promise<Response> | Response;
} | null = null;

async function handleAnalyticsRequest({ request, env, ctx }: WorkerContext): Promise<Response> {
  if (!analyticsApp) {
    const { createPublicAnalyticsApp } = await import("@openrin/server/analytics");
    analyticsApp = createPublicAnalyticsApp();
  }
  return analyticsApp.fetch(request, env, ctx);
}

async function handleStaticAsset(ctx: WorkerContext): Promise<Response> {
  const { request, pathname, env } = ctx;
  if (env.ASSETS) {
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) {
      if (pathname.startsWith("/assets/")) {
        return withImmutableHeader(asset);
      }
      return asset;
    }
  }
  if (pathname.startsWith("/assets/")) {
    return new Response("Not Found", { status: 404 });
  }
  return handleSsr(ctx);
}

async function handleSsr({ request, env, ctx, waitUntil }: WorkerContext): Promise<Response> {
  if (
    request.method === "GET" &&
    env.RIN_DISABLE_EDGE_CACHE !== "true" &&
    !hasD1BookmarkCookie(request)
  ) {
    const hit = await matchEdgePage(request.url, env, waitUntil);
    if (hit?.fresh) {
      return buildServedCacheResponse(hit.response, hit.cacheStatus, request);
    }
    if (hit) {
      waitUntil?.(renderAndStoreHtml(request, env, ctx, waitUntil));
      return buildServedCacheResponse(hit.response, hit.cacheStatus, request);
    }
    return renderAndStoreHtml(request, env, ctx, waitUntil);
  }

  return renderAndStoreHtml(request, env, ctx, waitUntil);
}

const ROUTES: readonly WorkerRoute[] = [
  {
    name: "internal-deny",
    match: prefix("/__rin_meta"),
    handle: () => new Response("Not Found", { status: 404 }),
  },
  {
    name: "embedded-admin",
    match: prefix("/admin"),
    handle: serveEmbeddedAdmin,
  },
  {
    name: "analytics-fast",
    match: prefix("/api/v1/analytics/"),
    handle: handleAnalyticsRequest,
  },
  {
    name: "api",
    match: prefix("/api"),
    handle: async ({ request, env, ctx }) => {
      const { handleApiRequest } = await import("./handlers/api.ts");
      return handleApiRequest(request, env, ctx);
    },
  },
  {
    name: "meta-feeds",
    match: anyOf(exact(...META_EXACT_PATHS), prefix("/blob/"), pattern(LOCALIZED_FEED_RE)),
    handle: async ({ request, env, ctx }) => {
      const { handleMetaRequest } = await import("./handlers/meta.ts");
      return handleMetaRequest(request, env, ctx);
    },
  },
  {
    name: "static-assets",
    match: anyOf(prefix("/assets/"), pattern(STATIC_EXT_RE)),
    handle: handleStaticAsset,
  },
  {
    name: "ssr",
    match: fallback(),
    handle: handleSsr,
  },
];

export default {
  async fetch(request: Request, env: RinEnv, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const waitUntil =
      ctx && typeof ctx.waitUntil === "function"
        ? (p: Promise<unknown>) => ctx.waitUntil(p)
        : undefined;

    return dispatchWorkerRoutes(ROUTES, {
      request,
      url,
      pathname: url.pathname,
      env,
      ctx,
      waitUntil,
    });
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
