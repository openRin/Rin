import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export const mediaServerPlugin = defineServerPlugin({
  id: "media",
  name: "Media Library",
  description: "Media asset uploads, variants, and storage management",
  defaultEnabled: true,
  ownedTables: ["media_assets", "media_variants"],
  inject: ["router"],
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/media", () =>
        import("../../routes/media.ts").then((m) => m.createMediaRoutes()),
      ),
    );
  },
});

export default mediaServerPlugin;
