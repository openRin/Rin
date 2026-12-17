import "./media.less";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { Image } from "lucide-vue-next";
import ArticleImagePickerDialog from "./ArticleImagePickerDialog.vue";
import StorageSettingsSection from "./StorageSettingsSection.vue";

export const mediaAdminPlugin = defineAdminPlugin({
  id: "media",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.provide("media", {
      ImagePickerDialog: ArticleImagePickerDialog,
    });
    ctx.onDispose(
      admin.addRoute({
        path: "/media",
        name: "media",
        component: () => import("./MediaPage.vue"),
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
