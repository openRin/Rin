import type { RinEnv } from "@openrin/server";
import type { WorkerContext } from "./router.ts";

export function withImmutableHeader(response: Response): Response {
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
      import("./admin-html.ts"),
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

export async function serveEmbeddedAdmin({ request, url, env }: WorkerContext): Promise<Response> {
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
