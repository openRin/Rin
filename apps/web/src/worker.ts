import { cf } from "@astrojs/cloudflare/hono";
import { buildEdgeCacheKey } from "@rin/core";
import {
  createApiApp,
  createPublicMetaApp,
  handleQueue,
  handleScheduled,
  type RinEnv,
} from "@rin/server";
import { toThemeMetadata } from "@rin/theme-sdk";
import { middleware, pages } from "astro/hono";
import { Hono } from "hono";
import { REGISTERED_THEMES } from "../rin.config.ts";
import { getCachedMeta, invalidateIsolateCaches } from "./lib/isolate-cache.ts";

const app = new Hono<{ Bindings: RinEnv }>();

const apiApp = createApiApp({
  themes: REGISTERED_THEMES.map(toThemeMetadata),
});
const metaApp = createPublicMetaApp();

app.use("/api/*", async (c, next) => {
  await next();
  const method = c.req.method;
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    invalidateIsolateCaches();
  }
});

app.route("/api", apiApp);
app.route("/", metaApp);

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
      const headers = new Headers(directAsset.headers);
      headers.set("Cache-Control", "public, max-age=31536000, immutable");
      return new Response(directAsset.body, {
        status: directAsset.status,
        statusText: directAsset.statusText,
        headers,
      });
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

app.all("/admin", (c) => serveEmbeddedAdmin(c.req.raw, c.env));
app.all("/admin/*", (c) => serveEmbeddedAdmin(c.req.raw, c.env));

const STATIC_EXT_RE =
  /\.(css|js|mjs|ico|png|jpe?g|webp|avif|gif|svg|woff2?|ttf|map|txt|xml|json)$/i;

function getDefaultEdgeCache(): Cache | null {
  if (typeof caches !== "undefined" && "default" in caches) {
    return (caches as unknown as { default: Cache }).default;
  }
  return null;
}

app.use("*", async (c, next) => {
  const req = c.req.raw;
  if (req.method !== "GET") {
    return next();
  }

  const url = new URL(req.url);
  if (url.pathname.startsWith("/_astro/") || STATIC_EXT_RE.test(url.pathname)) {
    return next();
  }

  const edgeCache = getDefaultEdgeCache();
  if (!edgeCache) {
    return next();
  }

  let waitUntilFn: ((p: Promise<unknown>) => void) | undefined;
  try {
    const ctx = c.executionCtx;
    waitUntilFn = (p) => ctx.waitUntil(p);
  } catch {
    waitUntilFn = undefined;
  }

  const { initialized, cacheEpoch } = await getCachedMeta(c.env.DB, waitUntilFn);
  if (!initialized) {
    return next();
  }

  const cacheKey = buildEdgeCacheKey(req.url, cacheEpoch);
  const cached = await edgeCache.match(cacheKey);
  if (cached) {
    const hitHeaders = new Headers(cached.headers);
    hitHeaders.set("X-Rin-Cache", "HIT");
    return new Response(cached.body, {
      status: cached.status,
      statusText: cached.statusText,
      headers: hitHeaders,
    });
  }

  await next();

  const res = c.res;
  const contentType = res.headers.get("content-type") ?? "";
  const cacheControl = res.headers.get("cache-control") ?? "";
  if (
    res.status === 200 &&
    contentType.includes("text/html") &&
    !cacheControl.includes("no-store")
  ) {
    const missHeaders = new Headers(res.headers);
    missHeaders.set("X-Rin-Cache", "MISS");
    const responseToServe = new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: missHeaders,
    });
    const toCache = responseToServe.clone();
    if (waitUntilFn) {
      waitUntilFn(edgeCache.put(cacheKey, toCache));
    }
    c.res = responseToServe;
  }
});

app.use(cf());
app.use(middleware());
app.use(pages());

export default {
  fetch: app.fetch,
  scheduled: handleScheduled,
  queue: handleQueue,
} satisfies ExportedHandler<RinEnv>;
