import { cf } from "@astrojs/cloudflare/hono";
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

const app = new Hono<{ Bindings: RinEnv }>();

const apiApp = createApiApp({
  themes: REGISTERED_THEMES.map(toThemeMetadata),
});
const metaApp = createPublicMetaApp();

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

app.use(cf());
app.use(middleware());
app.use(pages());

export default {
  fetch: app.fetch,
  scheduled: handleScheduled,
  queue: handleQueue,
} satisfies ExportedHandler<RinEnv>;
