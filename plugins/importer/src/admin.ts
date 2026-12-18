import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Upload } from "lucide-vue-next";
import { loadImporterAdminLocale } from "./i18n/admin-async.ts";

export const importerAdminPlugin = defineAdminPlugin({
  id: "importer",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadImporterAdminLocale));
    ctx.onDispose(
      admin.addRoute({
        path: "/import",
        name: "import",
        component: () => import("./admin/ImporterPage.vue"),
        meta: { titleKey: "admin.importer", skeleton: "form" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "importer",
        labelKey: "admin.importer",
        to: "/import",
        icon: Upload,
        section: "system",
        order: 30,
      }),
    );
  },
});

export default importerAdminPlugin;
