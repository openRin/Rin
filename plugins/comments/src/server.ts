import "@openrin/blog-core/events";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { defineServerPlugin, type TurnstileService } from "@openrin/plugin-kernel/server";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { registerCommentsServerErrors } from "./i18n/server-errors.ts";
import { COMMENTS_MIGRATIONS } from "./migrations.ts";
import {
  COMMENT_IMAGES_TABLE_PROVENANCE,
  COMMENTS_SETTING_PROVENANCE_RULES,
  COMMENTS_TABLE_PROVENANCE,
} from "./provenance.ts";
import { COMMENTS_MCP_TOOLS } from "./server/mcp-tools.ts";
import {
  registerCommentsMediaHooks,
  registerCommentsMediaRewriteHooks,
} from "./server/media-hooks.ts";
import { COMMENT_NOTIFICATION_EVENTS } from "./server/notification-events.ts";
import { commentsSettingsSection } from "./server/settings.ts";

registerBlogPermissions();
registerCommentsServerErrors();

export { COMMENTS_MIGRATIONS };

export const commentsServerPlugin = defineServerPlugin({
  id: "comments",
  name: "Comments",
  description: "Guest and member discussions with moderation and notifications",
  defaultEnabled: true,
  ownedTables: ["comments", "comment_images"],
  migrations: COMMENTS_MIGRATIONS,
  inject: { required: ["router"], optional: ["notifier", "mcp", "turnstile", "cache"] },
  apply(ctx) {
    const router = ctx.require("router");

    ctx.onDispose(
      router.lazy("/v1/comments", () =>
        import("./server/routes-public.ts").then((m) =>
          m.createPublicCommentsRoutes(
            () => ctx.service("turnstile") as TurnstileService | undefined,
            ctx.emit,
          ),
        ),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/comments", () =>
        import("./server/routes-admin.ts").then((m) => m.createAdminCommentsRoutes(ctx.emit)),
      ),
    );

    registerMcpToolList(ctx, COMMENTS_MCP_TOOLS);

    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        cacheCtx.onDispose(cache.registerTableProvenance(COMMENTS_TABLE_PROVENANCE));
        cacheCtx.onDispose(cache.registerTableProvenance(COMMENT_IMAGES_TABLE_PROVENANCE));
      }
      if (cache.registerSettingProvenance) {
        for (const rule of COMMENTS_SETTING_PROVENANCE_RULES) {
          cacheCtx.onDispose(cache.registerSettingProvenance(rule));
        }
      }
    });

    ctx.inject(["notifier"], (nCtx) => {
      const notifier = nCtx.require("notifier");
      if (notifier.registerEvent) {
        for (const eventDef of COMMENT_NOTIFICATION_EVENTS) {
          nCtx.onDispose(notifier.registerEvent(eventDef));
        }
      }
    });

    ctx.on("admin:settings-sections", (sections) => [...sections, commentsSettingsSection]);

    ctx.on("media:collect-live-refs", registerCommentsMediaHooks);
    ctx.on("media:rewrite-urls", registerCommentsMediaRewriteHooks);

    ctx.on("analytics:overview-batch", ({ db, statements, applyResults }) => {
      statements.push(db.prepare("SELECT COUNT(*) AS cnt FROM comments WHERE status = 'pending'"));
      applyResults.push((results, offset) => {
        const row = results[offset]?.results?.[0] as { cnt?: number } | undefined;
        return { pendingComments: Number(row?.cnt ?? 0) };
      });
    });
  },
});

export default commentsServerPlugin;
