import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { LayoutDashboard, Settings } from "lucide-vue-next";
import AdminSystemNotices from "./AdminSystemNotices.vue";
import GeneralSettingsSection from "./GeneralSettingsSection.vue";
import R2CacheSettingsSection from "./R2CacheSettingsSection.vue";
import SiteMirrorSettingsSection from "./SiteMirrorSettingsSection.vue";

export const adminConsoleAdminPlugin = defineAdminPlugin({
  id: "admin-console",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addRoute({
        path: "",
        name: "dashboard",
        component: () => import("./DashboardPage.vue"),
        meta: {
          titleKey: "admin.dashboard",
          skeleton: "dashboard",
        },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/settings",
        name: "settings",
        component: () => import("./SettingsPage.vue"),
        meta: {
          titleKey: "admin.settings",
          adminOnly: true,
          skeleton: "form",
        },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "dashboard",
        labelKey: "admin.dashboard",
        to: "/",
        icon: LayoutDashboard,
        section: "overview",
        order: 1,
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "settings",
        labelKey: "admin.settings",
        to: "/settings",
        icon: Settings,
        section: "system",
        order: 40,
        adminOnly: true,
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "general-settings",
        component: GeneralSettingsSection,
        order: 1,
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "site-mirror",
        component: SiteMirrorSettingsSection,
        order: 5,
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "r2-cache",
        component: R2CacheSettingsSection,
        order: 8,
      }),
    );
    ctx.onDispose(
      admin.addSlot("shell:notices", {
        id: "system-notices",
        component: AdminSystemNotices,
        order: 10,
      }),
    );
  },
});

export default adminConsoleAdminPlugin;
