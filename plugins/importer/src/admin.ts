import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Upload } from "lucide-vue-next";

export const importerAdminPlugin = defineAdminPlugin({
  id: "importer",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addRoute({
        path: "/import",
        name: "import",
        component: () => import("./ImporterPage.vue"),
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "importer",
        labelKey: "nav.import",
        to: "/import",
        icon: Upload,
        section: "system",
        order: 30,
      }),
    );
  },
});

export default importerAdminPlugin;
