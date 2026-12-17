import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Bell } from "lucide-vue-next";
import "./notifications.less";

export const notificationsAdminPlugin = defineAdminPlugin({
  id: "notifications",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addRoute({
        path: "/notifications",
        name: "notifications",
        component: () => import("./NotificationsPage.vue"),
        meta: { titleKey: "admin.notifications", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "notifications",
        labelKey: "admin.notifications",
        to: "/notifications",
        icon: Bell,
        section: "system",
        order: 25,
      }),
    );
  },
});

export default notificationsAdminPlugin;
