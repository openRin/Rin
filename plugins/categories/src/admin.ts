import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { FolderTree } from "lucide-vue-next";
import { loadCategoriesAdminLocale } from "./i18n/admin-async.ts";

export const categoriesAdminPlugin = defineAdminPlugin({
  id: "categories",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadCategoriesAdminLocale));
    ctx.onDispose(
      admin.addRoute({
        path: "/categories",
        name: "categories",
        component: () => import("./admin/CategoriesPage.vue"),
        meta: { titleKey: "admin.categories", skeleton: "list", featureId: "categories" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "categories",
        labelKey: "admin.categories",
        to: "/categories",
        icon: FolderTree,
        section: "content",
        order: 25,
        featureId: "categories",
      }),
    );
  },
});

export default categoriesAdminPlugin;
