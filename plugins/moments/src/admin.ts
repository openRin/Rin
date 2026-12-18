import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { MessageCircle } from "lucide-vue-next";
import { loadMomentsAdminLocale } from "./i18n/admin-async.ts";

export const momentsAdminPlugin = defineAdminPlugin({
  id: "moments",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadMomentsAdminLocale));
    ctx.onDispose(
      admin.addRoute({
        path: "/moments",
        name: "moments",
        component: () => import("./admin/MomentsPage.vue"),
        meta: { titleKey: "admin.moments", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/moments/new",
        name: "moment-new",
        component: () => import("./admin/MomentEditorPage.vue"),
        meta: { titleKey: "adminMoments.newTitle", wide: true, skeleton: "editor" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/moments/:id",
        name: "moment-edit",
        component: () => import("./admin/MomentEditorPage.vue"),
        meta: { titleKey: "adminMoments.title", wide: true, skeleton: "editor" },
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
