import "./themes.less";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Palette } from "lucide-vue-next";
import ActiveThemeWidget from "./ActiveThemeWidget.vue";

export default defineAdminPlugin({
  id: "themes",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addNavItem({
        id: "themes",
        to: "/themes",
        labelKey: "admin.themes",
        icon: Palette,
        section: "appearance",
        adminOnly: true,
        order: 65,
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        name: "themes",
        path: "/themes",
        component: () => import("./ThemesPage.vue"),
        meta: {
          titleKey: "admin.themes",
          adminOnly: true,
          skeleton: "form",
        },
      }),
    );
    ctx.onDispose(
      admin.addSlot("dashboard:widgets", {
        id: "themes:active-widget",
        component: ActiveThemeWidget,
        order: 20,
      }),
    );
  },
});
