import type { RinEnv } from "@openrin/server";
import {
  buildServedCacheResponse,
  hasD1BookmarkCookie,
  matchEdgePage,
  storeEdgePage,
} from "./lib/edge-cache.ts";
import {
  anyOf,
  dispatchWorkerRoutes,
  exact,
  fallback,
  prefix,
  type WorkerContext,
  type WorkerRoute,
} from "./lib/router.ts";

const FEED_SITEMAP_EXACT_PATHS = ["/sitemap.xml", "/rss.xml", "/atom.xml", "/feed.json"];
const META_EXACT_PATHS = ["/robots.txt", "/favicon.ico", "/favicon.png", "/apple-touch-icon.png"];

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isLocalizedFeedPath(pathname: string): boolean {
  if (pathname.charCodeAt(0) !== 47) return false;
  const secondSlash = pathname.indexOf("/", 1);
  if (secondSlash !== 3 && secondSlash !== 6) return false;
  if (!isAsciiAlpha(pathname.charCodeAt(1)) || !isAsciiAlpha(pathname.charCodeAt(2))) {
    return false;
  }
  if (secondSlash === 6) {
    if (
      pathname.charCodeAt(3) !== 45 ||
      !isAsciiAlpha(pathname.charCodeAt(4)) ||
      !isAsciiAlpha(pathname.charCodeAt(5))
    ) {
      return false;
    }
  }
  const suffix = pathname.slice(secondSlash + 1).toLowerCase();
  return suffix === "rss.xml" || suffix === "atom.xml" || suffix === "feed.json";
}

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

async function serveAdminHtmlWithFavicon(assetResponse: Response, env: RinEnv): Promise<Response> {
  if (!env.DB) {
    return withNoCacheHeader(assetResponse);
  }
  try {
    const [{ readCachedSiteFavicon }, { injectFaviconIntoAdminHtml }] = await Promise.all([
      import("@openrin/server/meta"),
      import("./lib/admin-html.ts"),
    ]);
    const favicon = await readCachedSiteFavicon(env.DB);
    if (!favicon) {
      return withNoCacheHeader(assetResponse);
    }
    const html = await assetResponse.text();
    const headers = new Headers(assetResponse.headers);
    headers.set("Cache-Control", "no-cache, must-revalidate");
    headers.delete("Content-Length");
    return new Response(injectFaviconIntoAdminHtml(html, favicon), {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers,
    });
  } catch {
    return withNoCacheHeader(assetResponse);
  }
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
      return serveAdminHtmlWithFavicon(directAsset, env);
    }
    return directAsset;
  }

  if (!url.pathname.startsWith("/admin/assets/")) {
    const spaIndex = await env.ASSETS.fetch(new Request(new URL("/admin/", url.origin), request));
    if (spaIndex.status >= 200 && spaIndex.status < 300) {
      return serveAdminHtmlWithFavicon(spaIndex, env);
    }
  }

  return new Response("Not Found", { status: 404 });
}

async function renderAndStorePublic(
  request: Request,
  env: RinEnv,
  ctx: ExecutionContext | undefined,
  renderFn: (req: Request, env: RinEnv, ctx?: ExecutionContext) => Promise<Response>,
  allowContentType: (contentType: string) => boolean,
): Promise<Response> {
  const res = await renderFn(request, env, ctx);
  const contentType = res.headers.get("content-type") ?? "";
  const cacheControl = res.headers.get("cache-control") ?? "";
  if (
    env.RIN_DISABLE_EDGE_CACHE !== "true" &&
    res.status === 200 &&
    allowContentType(contentType) &&
    !cacheControl.includes("no-store")
  ) {
    return storeEdgePage(request.url, res, request);
  }
  return res;
}

function isPublicSsrContentType(contentType: string): boolean {
  return (
    contentType.includes("text/html") ||
    contentType.includes("image/svg+xml") ||
    contentType.includes("application/xml") ||
    contentType.includes("application/json")
  );
}

function isFeedOrSitemapContentType(contentType: string): boolean {
  return contentType.includes("xml") || contentType.includes("json");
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

function isSameOriginRead(request: Request, url: URL): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const origin = request.headers.get("origin");
  return !origin || origin === url.origin;
}

function isSameOriginOrNoOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  return !origin || origin === url.origin;
}

async function handleStaticAsset({ request, pathname, env }: WorkerContext): Promise<Response> {
  if (env.ASSETS) {
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) {
      if (pathname.startsWith("/assets/") || pathname.startsWith("/fonts/")) {
        return withImmutableHeader(asset);
      }
      return asset;
    }
  }
  return new Response("Not Found", { status: 404 });
}

async function handleCachedPublic(
  { request, env, ctx }: WorkerContext,
  renderFn: (req: Request, env: RinEnv, ctx?: ExecutionContext) => Promise<Response>,
  allowContentType: (contentType: string) => boolean,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  const isHead = request.method === "HEAD";
  const effectiveRequest = isHead
    ? new Request(request.url, { method: "GET", headers: request.headers })
    : request;

  let res: Response;
  if (env.RIN_DISABLE_EDGE_CACHE !== "true" && !hasD1BookmarkCookie(effectiveRequest)) {
    const hit = await matchEdgePage(effectiveRequest.url);
    if (hit?.fresh) {
      res = buildServedCacheResponse(hit.response, hit.cacheStatus, effectiveRequest);
    } else {
      if (hit) {
        void hit.response.body?.cancel().catch(() => {});
      }
      res = await renderAndStorePublic(effectiveRequest, env, ctx, renderFn, allowContentType);
    }
  } else {
    res = await renderAndStorePublic(effectiveRequest, env, ctx, renderFn, allowContentType);
  }

  if (isHead) {
    void res.body?.cancel().catch(() => {});
    return new Response(null, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  }
  return res;
}

async function handleSsr(ctx: WorkerContext): Promise<Response> {
  return handleCachedPublic(
    ctx,
    async (req, env, execCtx) => {
      const { handleSsrRequest } = await import("./ssr/render-page.tsx");
      return handleSsrRequest(req, env, execCtx);
    },
    isPublicSsrContentType,
  );
}

async function handleFeedOrSitemap(ctx: WorkerContext): Promise<Response> {
  return handleCachedPublic(
    ctx,
    async (req, env, execCtx) => {
      const { handleMetaRequest } = await import("./handlers/meta.ts");
      return handleMetaRequest(req, env, execCtx);
    },
    isFeedOrSitemapContentType,
  );
}

async function ensurePrimaryD1Env(env: RinEnv): Promise<RinEnv> {
  if (env && typeof env === "object" && env.DB) {
    return env;
  }
  const { normalizePrimaryD1Env } = await import("@openrin/server/bindings");
  return normalizePrimaryD1Env(env);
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
    name: "health-fast",
    match: ({ pathname, request, url }) =>
      pathname === "/api/v1/health" && isSameOriginRead(request, url),
    handle: async ({ env, request }) => {
      const { handleHealthRequest } = await import("@openrin/server/health");
      return handleHealthRequest(env, request.method === "HEAD");
    },
  },
  {
    name: "site-fast",
    match: ({ pathname, request, url }) =>
      pathname === "/api/v1/site" && isSameOriginRead(request, url),
    handle: async ({ request, env }) => {
      const { handleSiteFastRequest } = await import("./handlers/site-fast.ts");
      return handleSiteFastRequest(request, env);
    },
  },
  {
    name: "analytics-fast",
    match: prefix("/api/v1/analytics/"),
    handle: handleAnalyticsRequest,
  },
  {
    name: "mcp-fast",
    match: ({ pathname, request, url }) =>
      pathname === "/api/mcp" && request.method === "POST" && isSameOriginOrNoOrigin(request, url),
    handle: async ({ request, env, ctx }) => {
      const { handleMcpFastRequest } = await import("./handlers/mcp-fast.ts");
      return handleMcpFastRequest(request, env, ctx);
    },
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
    name: "feeds-sitemap",
    match: anyOf(exact(...FEED_SITEMAP_EXACT_PATHS), ({ pathname }) =>
      isLocalizedFeedPath(pathname),
    ),
    handle: handleFeedOrSitemap,
  },
  {
    name: "meta-blobs",
    match: anyOf(exact(...META_EXACT_PATHS), prefix("/blob/")),
    handle: async ({ request, env, ctx }) => {
      const { handleMetaRequest } = await import("./handlers/meta.ts");
      return handleMetaRequest(request, env, ctx);
    },
  },
  {
    name: "cf-live",
    match: prefix("/_live/"),
    handle: async ({ request, env }) => {
      const { handleLiveRequest } = await import("./handlers/live.ts");
      return handleLiveRequest(request, env);
    },
  },
  {
    name: "static-assets",
    match: anyOf(prefix("/assets/"), prefix("/fonts/")),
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
    const resolvedEnv = await ensurePrimaryD1Env(env);
    const url = new URL(request.url);

    return dispatchWorkerRoutes(ROUTES, {
      request,
      url,
      pathname: url.pathname,
      env: resolvedEnv,
      ctx,
    });
  },

  async scheduled(controller: ScheduledController, env: RinEnv, ctx: ExecutionContext) {
    const resolvedEnv = await ensurePrimaryD1Env(env);
    const { handleScheduled } = await import("./handlers/background.ts");
    return handleScheduled(controller, resolvedEnv, ctx);
  },

  async queue(batch: MessageBatch<unknown>, env: RinEnv, ctx: ExecutionContext) {
    const resolvedEnv = await ensurePrimaryD1Env(env);
    const { handleQueue } = await import("./handlers/background.ts");
    return handleQueue(batch, resolvedEnv, ctx);
  },

  async email(message: ForwardableEmailMessage, env: RinEnv, ctx: ExecutionContext) {
    const resolvedEnv = await ensurePrimaryD1Env(env);
    const { handleEmail } = await import("./handlers/background.ts");
    return handleEmail(message, resolvedEnv, ctx);
  },
} satisfies ExportedHandler<RinEnv>;
