import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import type { RinEnv, Router, ServerEnv } from "@openrin/server";
import type { WorkerLifecycleHooks } from "@openrin/web-host";

registerBlogPermissions();

export const queryParamCacheRoutes: Readonly<Record<string, readonly string[]>> = {
  "/search": ["q"],
};

function registerLazyFeedRoutes(app: Router<ServerEnv>): void {
  const load = () => import("@openrin/plugin-entries/feeds");
  app.get("/rss.xml", async (c) => (await load()).handleRssRequest(c));
  app.get("/:locale/rss.xml", async (c) => (await load()).handleRssRequest(c));
  app.get("/atom.xml", async (c) => (await load()).handleAtomRequest(c));
  app.get("/:locale/atom.xml", async (c) => (await load()).handleAtomRequest(c));
  app.get("/feed.json", async (c) => (await load()).handleJsonFeedRequest(c));
  app.get("/:locale/feed.json", async (c) => (await load()).handleJsonFeedRequest(c));
}

function registerLazySitemapRoute(app: Router<ServerEnv>): void {
  const load = () => import("@openrin/plugin-entries/sitemap");
  app.get("/sitemap.xml", async (c) => (await load()).handleSitemapRequest(c));
  app.get("/sitemap.xsl", async (c) => (await load()).handleSitemapXslRequest(c));
}

export const hooks: WorkerLifecycleHooks = {
  metaExtraRoutes: [registerLazyFeedRoutes, registerLazySitemapRoute],
  onApiKernelInit: (kernel) => {
    registerBlogPermissions();
    kernel.provide(
      "mirrorSync" as never,
      (async (origin: string, env: RinEnv, options?: { background?: boolean }) => {
        const { runMirrorFullSync } = await import("@openrin/plugin-r2-mirror/mirror-hooks");
        return runMirrorFullSync(origin, env, options);
      }) as never,
    );
  },
  onAfterApiMutation: async (ctx) => {
    const { handleMirrorAfterApiMutation } = await import("@openrin/plugin-r2-mirror/mirror-hooks");
    return handleMirrorAfterApiMutation(ctx);
  },
  onQueueBatch: async (batch, env, _ctx, runDefault) => {
    const { handleMirrorQueueBatch } = await import("@openrin/plugin-r2-mirror/mirror-hooks");
    await handleMirrorQueueBatch(batch, env, runDefault);
  },
};
