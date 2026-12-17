import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Puzzle } from "lucide-vue-next";

export default defineAdminPlugin({
  id: "modules",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addNavItem({
        id: "modules",
        labelKey: "admin.modules",
        to: "/modules",
        icon: Puzzle,
        section: "system",
        order: 10,
        adminOnly: true,
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        name: "modules",
        path: "/modules",
        component: () => import("./ModulesPage.vue"),
        meta: {
          titleKey: "admin.modules",
          adminOnly: true,
          skeleton: "grid",
        },
      }),
    );
  },
});
