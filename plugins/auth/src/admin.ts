import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { KeyRound, UserCog } from "lucide-vue-next";
import AuthSettingsSection from "./AuthSettingsSection.vue";
import SidebarUserFooter from "./SidebarUserFooter.vue";

export const authAdminPlugin = defineAdminPlugin({
  id: "auth",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addRootRoute({
        path: "/login",
        name: "login",
        component: () => import("./LoginPage.vue"),
      }),
    );
    ctx.onDispose(
      admin.addRootRoute({
        path: "/setup",
        name: "setup",
        component: () => import("./SetupPage.vue"),
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/users",
        name: "users",
        component: () => import("./UsersPage.vue"),
        meta: { adminOnly: true, titleKey: "admin.users", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/tokens",
        name: "tokens",
        component: () => import("./TokensPage.vue"),
        meta: { titleKey: "admin.tokens", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "users",
        labelKey: "admin.users",
        to: "/users",
        icon: UserCog,
        section: "system",
        adminOnly: true,
        order: 15,
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "tokens",
        labelKey: "admin.tokens",
        to: "/tokens",
        icon: KeyRound,
        section: "system",
        order: 20,
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "auth-settings",
        component: AuthSettingsSection,
        order: 50,
      }),
    );
    ctx.onDispose(
      admin.addSlot("sidebar:footer", {
        id: "auth-user-footer",
        component: SidebarUserFooter,
        order: 10,
      }),
    );
  },
});

export default authAdminPlugin;
