import type { RinEnv } from "@openrin/server";
import { createPublicMetaApp } from "@openrin/server/meta";
import { registerFeedRoutes } from "../../../../plugins/entries/src/feeds.ts";
import { registerSitemapRoute } from "../../../../plugins/entries/src/sitemap.ts";

let metaApp: ReturnType<typeof createPublicMetaApp> | null = null;

export async function handleMetaRequest(
  request: Request,
  env: RinEnv,
  ctx?: ExecutionContext,
): Promise<Response> {
  if (!metaApp) {
    metaApp = createPublicMetaApp({
      extraRoutes: [registerFeedRoutes, registerSitemapRoute],
    });
  }
  return metaApp.fetch(request, env, ctx);
}
