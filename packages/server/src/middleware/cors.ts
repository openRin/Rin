import { SETTING_KEYS } from "@rin/core";
import { siteSettings } from "@rin/db";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import type { ServerEnv } from "../env.ts";

async function getAllowedOrigins(
  c: Parameters<MiddlewareHandler<ServerEnv>>[0],
): Promise<string[]> {
  try {
    const db = c.get("db");
    const rows = await db
      .select({ valueJson: siteSettings.valueJson })
      .from(siteSettings)
      .where(eq(siteSettings.key, SETTING_KEYS.ADMIN_CORS_ORIGINS))
      .limit(1);

    if (!rows[0]?.valueJson) {
      return [];
    }
    const parsed = JSON.parse(rows[0].valueJson);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export const dynamicCorsMiddleware: MiddlewareHandler<ServerEnv> = async (c, next) => {
  const origin = c.req.header("Origin");
  if (!origin) {
    return next();
  }

  const requestOrigin = new URL(c.req.url).origin;
  let allowed = origin === requestOrigin;
  if (!allowed) {
    const configured = await getAllowedOrigins(c);
    allowed = configured.includes(origin);
  }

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
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
      },
    });
  }

  await next();

  if (allowed) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Credentials", "true");
    c.header("Vary", "Origin");
  }
};
