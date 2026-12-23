import "@openrin/blog-core/events";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { registerRevisionsServerErrors } from "./i18n/server-errors.ts";
import { REVISIONS_MIGRATIONS } from "./migrations/index.ts";

registerBlogPermissions();
registerRevisionsServerErrors();

export { REVISIONS_MIGRATIONS };

export const revisionsServerPlugin = defineServerPlugin({
  id: "revisions",
  name: "Post Revisions",
  description: "Automatic post revision history with diff viewer and lossless restore",
  defaultEnabled: false,
  ownedTables: ["entry_revisions"],
  migrations: REVISIONS_MIGRATIONS,
  inject: { required: ["router"], optional: ["cache"] },
  apply(ctx) {
    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        cacheCtx.onDispose(
          cache.registerTableProvenance({
            table: "entry_revisions",
            ignore: true,
            privateFallback: true,
          }),
        );
      }
    });

    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/entries", () =>
        import("./server/routes.ts").then((m) => m.createRevisionRoutes()),
      ),
    );

    ctx.on("entry:before-update", async (payload) => {
      const { recordRevisionsOnEntryUpdate } = await import("./server/store.ts");
      await recordRevisionsOnEntryUpdate(payload);
    });
  },
});

export default revisionsServerPlugin;
