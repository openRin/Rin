import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { registerImporterServerErrors } from "./i18n/server-errors.ts";

registerBlogPermissions();
registerImporterServerErrors();

export const importerServerPlugin = defineServerPlugin({
  id: "importer",
  name: "Data Importer",
  description: "Import from Markdown, WordPress XML, or Rin JSON exports",
  defaultEnabled: true,
  inject: ["router"],
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/import", () =>
        import("./server/importer.ts").then((m) => m.createImporterRoutes()),
      ),
    );
  },
});

export default importerServerPlugin;
