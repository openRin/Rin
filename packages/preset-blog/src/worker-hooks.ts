import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import type { RouterContext } from "@openrin/contracts/router";
import { isMissingTableError } from "@openrin/core";
import type { RinEnv, Router, ServerEnv } from "@openrin/server";
import { attachWriteProvenance } from "@openrin/server/input-provenance";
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

async function hasEntriesTable(db: D1Database | undefined): Promise<boolean> {
  if (!db) return false;
  try {
    await db.prepare("SELECT 1 FROM entries LIMIT 1").first();
    return true;
  } catch (err) {
    if (isMissingTableError(err)) return false;
    throw err;
  }
}

export const hooks: WorkerLifecycleHooks = {
  extraRoutes: [
    {
      name: "sitemap-xsl",
      match: ({ pathname }) => pathname === "/sitemap.xsl",
      handle: async ({ env }) => {
        if (!(await hasEntriesTable(env.DB))) {
          return new Response("Not Found", { status: 404 });
        }
        const { SITEMAP_XSL } = await import("@openrin/plugin-entries/sitemap");
        return new Response(SITEMAP_XSL, {
          status: 200,
          headers: {
            "Content-Type": "application/xslt+xml; charset=utf-8",
            "Cache-Control": "public, max-age=86400",
          },
        });
      },
    },
  ],
  metaExtraRoutes: [registerLazyFeedRoutes, registerLazySitemapRoute],
  onApiKernelInit: (kernel) => {
    registerBlogPermissions();
    kernel
      .service("cache")
      ?.registerTableProvenance?.({ table: "notification_channels", privateFallback: true });
    kernel.service("router")?.use("/v1/admin/modules", async (ctx, next) => {
      await next();
      const c = ctx as RouterContext<ServerEnv>;
      if (c.req.method !== "PATCH" || !c.res.ok) return;
      const tracker = c.get("writeProvenance");
      const manifests = c.get("pluginHost")?.getAllManifests();
      const input = c.req.valid<{ modules: Record<string, boolean> }>("json");
      if (!tracker || !input?.modules || !manifests) return;
      const privateOnly = Object.keys(input.modules).every((id) =>
        manifests.some((m) => m.id === id && m.affectsPublicSite === false),
      );
      if (!privateOnly) return;
      tracker.structuralTables.delete("setting:modules.states");
      tracker.mutatedTags.delete("site:modules");
      // Kernel middleware wraps d1SessionMiddleware, which already took its snapshot.
      attachWriteProvenance(c.res, tracker);
    });
    kernel.provide(
      "mirrorSync" as never,
      (async (origin: string, env: RinEnv, options?: { background?: boolean }) => {
        const { runMirrorFullSync } = await import("@openrin/plugin-r2-mirror/mirror-hooks");
        return runMirrorFullSync(origin, env, options);
      }) as never,
    );
    kernel.provide(
      "proseEmbedResolver" as never,
      (async (input: {
        env: RinEnv;
        db: D1Database;
        html: string;
        entry: Record<string, unknown>;
        locale: string;
      }) => {
        const { resolveProseEmbedsHtml } = await import("@openrin/web-host");
        return resolveProseEmbedsHtml(input.env, input.db as never, input.html, {
          entry: input.entry,
          locale: input.locale,
        });
      }) as never,
    );
    kernel.provide(
      "proseEmbedAssetUrls" as never,
      (async () => {
        const { getAssetManifest } = await import("@openrin/web-host/asset-manifest");
        const manifest = getAssetManifest();
        const pluginCss = manifest.pluginCss ?? {};
        return Object.values(pluginCss).filter(
          (url): url is string =>
            typeof url === "string" && (url.startsWith("/") || url.startsWith("http://localhost:")),
        );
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
