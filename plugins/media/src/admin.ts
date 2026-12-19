import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Image } from "lucide-vue-next";
import { defineAsyncComponent } from "vue";
import { loadMediaAdminLocale } from "./i18n/admin-async.ts";

const ArticleImagePickerDialog = defineAsyncComponent(
  () => import("./admin/ArticleImagePickerDialog.vue"),
);
const StorageSettingsSection = defineAsyncComponent(
  () => import("./admin/StorageSettingsSection.vue"),
);

export const mediaAdminPlugin = defineAdminPlugin({
  id: "media",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadMediaAdminLocale));
    ctx.provide("media", {
      ImagePickerDialog: ArticleImagePickerDialog,
    });
    ctx.onDispose(
      admin.addRoute({
        path: "/media",
        name: "media",
        component: () => import("./admin/MediaPage.vue"),
        meta: { titleKey: "admin.media", skeleton: "grid" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "media",
        labelKey: "admin.media",
        to: "/media",
        icon: Image,
        section: "content",
        order: 50,
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "media-storage",
        component: StorageSettingsSection,
        order: 10,
      }),
    );
  },
});

export default mediaAdminPlugin;
