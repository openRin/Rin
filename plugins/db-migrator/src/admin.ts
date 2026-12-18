import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Database } from "lucide-vue-next";

export const dbMigratorAdminPlugin = defineAdminPlugin({
  id: "db-migrator",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addRoute({
        path: "/db-migrator",
        name: "db-migrator",
        component: () => import("./admin/DbMigratorPage.vue"),
        meta: { titleKey: "admin.dbMigrator", skeleton: "form" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "db-migrator",
        labelKey: "admin.dbMigrator",
        to: "/db-migrator",
        icon: Database,
        section: "system",
        order: 35,
      }),
    );
  },
});

export default dbMigratorAdminPlugin;
