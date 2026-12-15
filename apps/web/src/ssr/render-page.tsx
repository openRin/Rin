import type { RinEnv } from "@openrin/server";
import { renderHtmlDocument } from "@openrin/theme-sdk";
import { applyPublicPageHeaders } from "../lib/render-context.ts";
import { loadRoute } from "../lib/route-loader.ts";
import { renderThemeRoute } from "./page-registry.tsx";

export async function handleSsrRequest(
  request: Request,
  env: RinEnv,
  _ctx?: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const route = await loadRoute(url, env);
  const html = await renderHtmlDocument(renderThemeRoute(url, route));
  const headers = new Headers({ "Content-Type": "text/html; charset=utf-8" });
  const missing = route.mode === "not_found";
  if (missing) {
    headers.set("Cache-Control", "no-store");
  } else {
    applyPublicPageHeaders(headers, route.site.initialized, route.site.cacheEpoch);
  }
  return new Response(html, { status: missing ? 404 : 200, headers });
}
