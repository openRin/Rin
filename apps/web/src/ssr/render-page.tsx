import type { RinEnv } from "@openrin/server";
import { renderHtmlDocument } from "@openrin/theme-sdk";
import { applyPublicPageHeaders } from "../lib/render-context.ts";
import { loadRoute } from "../lib/route-loader.ts";
import { renderThemeRoute } from "./page-registry.tsx";

const BOOKMARK_COOKIE_RE = /^[a-zA-Z0-9._:-]{1,256}$/;

function readD1BookmarkCookie(request: Request): string | undefined {
  const rawCookie = request.headers.get("cookie");
  if (!rawCookie) return undefined;
  for (const part of rawCookie.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name !== "rin_d1_bookmark") continue;
    try {
      const value = decodeURIComponent(part.slice(eq + 1).trim()).trim();
      return BOOKMARK_COOKIE_RE.test(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function handleSsrRequest(
  request: Request,
  env: RinEnv,
  _ctx?: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const route = await loadRoute(url, env, readD1BookmarkCookie(request));
  const html = renderHtmlDocument(renderThemeRoute(url, route));
  const headers = new Headers({ "Content-Type": "text/html; charset=utf-8" });
  const missing = route.mode === "not_found";
  if (missing) {
    headers.set("Cache-Control", "no-store");
  } else {
    applyPublicPageHeaders(headers, route.site.initialized, route.site.cacheEpoch);
  }
  return new Response(html, { status: missing ? 404 : 200, headers });
}
