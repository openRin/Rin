import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { MessageCircle } from "lucide-vue-next";

export const momentsAdminPlugin = defineAdminPlugin({
  id: "moments",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addRoute({
        path: "/moments",
        name: "moments",
        component: () => import("./MomentsPage.vue"),
        meta: { titleKey: "admin.moments", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "moments",
        labelKey: "admin.moments",
        to: "/moments",
        icon: MessageCircle,
        section: "content",
        order: 20,
      }),
    );
  },
});

export default momentsAdminPlugin;
