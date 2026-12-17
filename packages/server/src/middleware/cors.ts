import { readSetting, SETTING_KEYS } from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import { getIsolateCache, invalidateIsolateCache } from "../isolate-cache.ts";
import type { MiddlewareHandler } from "../router.ts";

const CORS_CACHE_TTL_MS = 30_000;

export function invalidateCorsOriginsCache(d1?: D1Database): void {
  if (d1) {
    delete getIsolateCache(d1).corsOrigins;
    return;
  }
  invalidateIsolateCache();
}

async function getAllowedOrigins(
  c: Parameters<MiddlewareHandler<ServerEnv>>[0],
): Promise<{ origins: string[]; cacheHit: boolean }> {
  const now = Date.now();
  const bucket = getIsolateCache(c.env.DB);
  if (bucket.corsOrigins && bucket.corsOrigins.expiresAt > now) {
    return { origins: bucket.corsOrigins.origins, cacheHit: true };
  }

  const db = c.get("db");
  const parsed = await readSetting<unknown>(db, SETTING_KEYS.ADMIN_CORS_ORIGINS, []);
  const origins = Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === "string")
    : [];
  bucket.corsOrigins = { origins, expiresAt: now + CORS_CACHE_TTL_MS };
  return { origins, cacheHit: false };
}

export const dynamicCorsMiddleware: MiddlewareHandler<ServerEnv> = async (c, next) => {
  const endTiming = c.get("timing")?.start("cors");
  const origin = c.req.header("Origin");
  if (!origin) {
    endTiming?.("no-origin");
    await next();
    return;
  }

  const requestOrigin = new URL(c.req.url).origin;
  let allowed = origin === requestOrigin;
  let corsDesc = "same-origin";
  if (!allowed) {
    const { origins, cacheHit } = await getAllowedOrigins(c);
    allowed = origins.includes(origin);
    corsDesc = cacheHit ? "cache-hit" : "origin-db";
  }
  endTiming?.(corsDesc);

  if (c.req.method === "OPTIONS") {
    if (!allowed) {
      return c.body(null, 403);
    }
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers":
          "Content-Type, Authorization, X-D1-Bookmark, If-None-Match, Accept-Language, X-Rin-Locale, Mcp-Session-Id, MCP-Protocol-Version",
        "Access-Control-Expose-Headers": "Server-Timing, X-D1-Bookmark, ETag, Mcp-Session-Id",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
      },
    });
  }

  await next();

  if (allowed) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Credentials", "true");
    c.header("Access-Control-Expose-Headers", "Server-Timing, X-D1-Bookmark, ETag, Mcp-Session-Id");
    c.header("Vary", "Origin");
  }
};
