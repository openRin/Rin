import { MOMENT_RULE } from "./provenance.ts";
import "@openrin/blog-core/events";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { prepareCacheEpochBumpStatement } from "@openrin/core";
import { defineServerPlugin, type MarkdownService } from "@openrin/plugin-kernel/server";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { registerMomentsServerErrors } from "./i18n/server-errors.ts";
import { MOMENTS_MIGRATIONS } from "./migrations.ts";
import { MOMENTS_MCP_TOOLS } from "./server/mcp-tools.ts";
import {
  registerMomentsMediaHooks,
  registerMomentsMediaRewriteHooks,
} from "./server/media-hooks.ts";
import { isMissingMomentRenderVersionColumnError } from "./server/moments-helpers.ts";
import {
  collectMomentsCacheNotices,
  handleRerenderStaleMomentsTask,
  RERENDER_STALE_MOMENTS_TASK,
} from "./server/stale-renders-worker.ts";

registerBlogPermissions();
registerMomentsServerErrors();

export { MOMENTS_MIGRATIONS };

export const momentsServerPlugin = defineServerPlugin({
  id: "moments",
  name: "Moments",
  description: "Lightweight short-form status stream and microblog",
  defaultEnabled: true,
  ownedTables: ["moments"],
  migrations: MOMENTS_MIGRATIONS,
  inject: { required: ["router"], optional: ["queue", "mcp", "markdown", "cache"] },
  apply(ctx) {
    const router = ctx.require("router");
    let markdownService: MarkdownService | null = null;
    ctx.inject(["markdown"], (mdCtx) => {
      markdownService = mdCtx.require("markdown");
      mdCtx.onDispose(() => {
        markdownService = null;
      });
    });

    ctx.onDispose(
      router.lazy("/v1/moments", () =>
        import("./server/moments.ts").then((m) =>
          m.createMomentsRoutes(ctx.emit, () => markdownService?.getHooks()),
        ),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/moments", () =>
        import("./server/moments-stale-renders.ts").then((m) =>
          m.createMomentsAdminRoutes(() => markdownService?.getHooks()),
        ),
      ),
    );

    ctx.on("sitemap:urls", (urls) => [
      ...urls,
      { path: "/moments", changefreq: "daily", priority: 0.6 },
    ]);

    ctx.on("media:collect-live-refs", registerMomentsMediaHooks);
    ctx.on("media:rewrite-urls", registerMomentsMediaRewriteHooks);

    ctx.inject(["queue"], (qPluginCtx) => {
      const queue = qPluginCtx.require("queue");
      qPluginCtx.onDispose(
        queue.register(
          "moments:compile",
          async (data, qCtx) => {
            const momentId = Number(data.momentId);
            if (!Number.isInteger(momentId) || momentId < 1) return;
            const db = qCtx.db as unknown as D1Database;
            const row = await db
              .prepare("SELECT id, content_md, translations_json FROM moments WHERE id = ? LIMIT 1")
              .bind(momentId)
              .first<{ id: number; content_md: string; translations_json: string }>();
            if (!row) return;

            const { RENDER_VERSION, renderMarkdownEdgeFallback } = await import(
              "@openrin/markdown/edge"
            );
            const compileOpts = { ...markdownService?.getHooks(), allowStyleBlocks: true };
            const compiled = await renderMarkdownEdgeFallback(row.content_md, compileOpts);
            let nextTranslationsJson = row.translations_json || "{}";
            let translationsFailed = false;
            try {
              const parsed = JSON.parse(nextTranslationsJson) as Record<
                string,
                { contentMd?: string; renderedHtml?: string }
              >;
              if (parsed && typeof parsed === "object") {
                const updated: Record<string, { contentMd: string; renderedHtml: string }> = {};
                for (const [loc, tr] of Object.entries(parsed)) {
                  if (tr?.contentMd) {
                    updated[loc] = {
                      contentMd: tr.contentMd,
                      renderedHtml: (await renderMarkdownEdgeFallback(tr.contentMd, compileOpts))
                        .renderedHtml,
                    };
                  }
                }
                nextTranslationsJson = JSON.stringify(updated);
              }
            } catch (err) {
              translationsFailed = true;
              console.error(
                `[moments] Failed to parse or compile translations_json for moment ${momentId}:`,
                err,
              );
            }

            const nowIso = new Date().toISOString();
            const updateWithoutVersion = () =>
              db.batch([
                db
                  .prepare(
                    "UPDATE moments SET rendered_html = ?, translations_json = ?, updated_at = ? WHERE id = ?",
                  )
                  .bind(compiled.renderedHtml, nextTranslationsJson, nowIso, momentId),
                prepareCacheEpochBumpStatement(db, nowIso),
              ]);
            if (translationsFailed) {
              await updateWithoutVersion();
            } else {
              try {
                await db.batch([
                  db
                    .prepare(
                      "UPDATE moments SET rendered_html = ?, translations_json = ?, render_version = ?, updated_at = ? WHERE id = ?",
                    )
                    .bind(
                      compiled.renderedHtml,
                      nextTranslationsJson,
                      RENDER_VERSION,
                      nowIso,
                      momentId,
                    ),
                  prepareCacheEpochBumpStatement(db, nowIso),
                ]);
              } catch (err) {
                if (!isMissingMomentRenderVersionColumnError(err)) throw err;
                await updateWithoutVersion();
              }
            }
          },
          {
            pluginId: "moments",
            title: "adminMoments.taskCompile",
            permission: "moments:manage:any",
            cacheScope: "moments",
            retryable: true,
          },
        ),
      );
      qPluginCtx.onDispose(
        queue.register(
          RERENDER_STALE_MOMENTS_TASK,
          async (data, qCtx) => {
            await handleRerenderStaleMomentsTask(data, qCtx, markdownService?.getHooks());
          },
          {
            pluginId: "moments",
            title: "adminMoments.taskRerenderStale",
            permission: "moments:manage:any",
            retryable: false,
          },
        ),
      );
    });

    ctx.on("admin:cache-notices", async (payload) => {
      await collectMomentsCacheNotices(payload);
    });

    registerMcpToolList(ctx, MOMENTS_MCP_TOOLS);

    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        cacheCtx.onDispose(cache.registerTableProvenance(MOMENT_RULE));
      }
    });
  },
});

export default momentsServerPlugin;
