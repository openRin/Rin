import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { registerPluginMcpTools } from "@openrin/server/mcp-tools";
import { COMMENTS_MIGRATIONS } from "./migrations.ts";
import { commentsSettingsSection } from "./settings.ts";

export { COMMENTS_MIGRATIONS };

export const commentsServerPlugin = defineServerPlugin({
  id: "comments",
  name: "Comments",
  description: "Guest and member discussions with moderation and notifications",
  defaultEnabled: true,
  ownedTables: ["comments"],
  migrations: COMMENTS_MIGRATIONS,
  inject: { required: ["router"], optional: ["notifier", "mcp"] },
  apply(ctx) {
    const router = ctx.require("router");

    ctx.onDispose(
      router.lazy("/v1/comments", () =>
        import("./routes-public.ts").then((m) => m.createPublicCommentsRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/comments", () =>
        import("./routes-admin.ts").then((m) => m.createAdminCommentsRoutes()),
      ),
    );

    registerPluginMcpTools(ctx, "comments");

    ctx.on("admin:settings-sections", (sections) => [...sections, commentsSettingsSection]);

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
