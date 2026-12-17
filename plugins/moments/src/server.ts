import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { registerPluginMcpTools } from "@openrin/server/mcp-tools";
import { MOMENTS_MIGRATIONS } from "./migrations.ts";

export { MOMENTS_MIGRATIONS };

export const momentsServerPlugin = defineServerPlugin({
  id: "moments",
  name: "Moments",
  description: "Lightweight short-form status stream and microblog",
  defaultEnabled: true,
  ownedTables: ["moments"],
  migrations: MOMENTS_MIGRATIONS,
  inject: { required: ["router"], optional: ["mcp"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/moments", () => import("./moments.ts").then((m) => m.createMomentsRoutes())),
    );

    ctx.on("sitemap:urls", (urls) => [
      ...urls,
      { path: "/moments", changefreq: "daily", priority: 0.6 },
    ]);

    registerPluginMcpTools(ctx, "moments");
  },
});

export default momentsServerPlugin;
