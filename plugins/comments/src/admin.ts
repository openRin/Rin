import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { MessageSquare } from "lucide-vue-next";
import { defineAsyncComponent } from "vue";
import { loadCommentsAdminLocale } from "./i18n/admin-async.ts";

const CommentsSettingsSection = defineAsyncComponent(
  () => import("./admin/CommentsSettingsSection.vue"),
);

export const commentsAdminPlugin = defineAdminPlugin({
  id: "comments",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadCommentsAdminLocale));
    ctx.onDispose(
      admin.addRoute({
        path: "/comments",
        name: "comments",
        component: () => import("./admin/CommentsPage.vue"),
        meta: { titleKey: "admin.comments", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "comments",
        labelKey: "admin.comments",
        to: "/comments",
        icon: MessageSquare,
        section: "content",
        order: 30,
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "comments-settings",
        component: CommentsSettingsSection,
        order: 30,
      }),
    );
  },
});

export default commentsAdminPlugin;
