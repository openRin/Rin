import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Users } from "lucide-vue-next";
import FriendsSettingsSection from "./admin/FriendsSettingsSection.vue";
import { loadFriendsAdminLocale } from "./i18n/admin-async.ts";

export const friendsAdminPlugin = defineAdminPlugin({
  id: "friends",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadFriendsAdminLocale));
    ctx.onDispose(
      admin.addRoute({
        path: "/friends",
        name: "friends",
        component: () => import("./admin/FriendsPage.vue"),
        meta: { titleKey: "admin.friends", skeleton: "list", featureId: "friends" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "friends",
        labelKey: "admin.friends",
        to: "/friends",
        icon: Users,
        section: "content",
        order: 40,
        featureId: "friends",
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "friends-settings",
        component: FriendsSettingsSection,
        order: 40,
      }),
    );
  },
});

export default friendsAdminPlugin;
