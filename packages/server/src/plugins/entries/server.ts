import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export const entriesServerPlugin = defineServerPlugin({
  id: "entries",
  name: "Entries & Pages",
  description: "Multilingual posts, pages, and AI entry translation",
  defaultEnabled: true,
  ownedTables: ["entries", "entry_translations"],
  inject: ["router"],
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/entries", () =>
        import("../../routes/entries.ts").then((m) => m.createEntryRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/ai", () =>
        import("../../routes/ai.ts").then((m) => m.createAdminAiRoutes()),
      ),
    );
  },
});

export default entriesServerPlugin;
