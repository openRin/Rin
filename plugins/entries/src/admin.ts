import { registerBlogI18n } from "@openrin/blog-core/i18n";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { FileText } from "lucide-vue-next";
import AiSettingsSection from "./admin/AiSettingsSection.vue";
import EntriesSettingsSection from "./admin/EntriesSettingsSection.vue";
import { mediaImagePicker } from "./admin/media-service.ts";

registerBlogI18n();

export const entriesAdminPlugin = defineAdminPlugin({
  id: "entries",
  inject: { required: ["admin"], optional: ["media"] },
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addMessages("en", { adminSettings: { entriesReadingSection: "Reading & Display" } }),
    );
    ctx.onDispose(
      admin.addMessages("zh-CN", { adminSettings: { entriesReadingSection: "阅读与展示" } }),
    );
    ctx.onDispose(
      admin.addMessages("zh-TW", { adminSettings: { entriesReadingSection: "閱讀與顯示" } }),
    );
    ctx.onDispose(
      admin.addMessages("ja", { adminSettings: { entriesReadingSection: "閲覧と表示" } }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/entries",
        name: "entries",
        component: () => import("./admin/EntriesPage.vue"),
        meta: { entryType: "post", titleKey: "admin.entries", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/pages",
        name: "pages",
        component: () => import("./admin/EntriesPage.vue"),
        meta: { entryType: "page", titleKey: "admin.pages", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/entries/new",
        name: "entry-new",
        component: () => import("./admin/EntryEditorPage.vue"),
        meta: { titleKey: "adminEditor.newEntry", wide: true, skeleton: "editor" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/entries/:id",
        name: "entry-edit",
        component: () => import("./admin/EntryEditorPage.vue"),
        meta: { titleKey: "adminEditor.editEntry", wide: true, skeleton: "editor" },
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "entries",
        labelKey: "admin.entries",
        to: "/entries",
        icon: FileText,
        section: "content",
        order: 10,
      }),
    );
    ctx.onDispose(
      admin.addNavItem({
        id: "pages",
        labelKey: "admin.pages",
        to: "/pages",
        icon: FileText,
        section: "content",
        order: 15,
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "entries-reading",
        component: EntriesSettingsSection,
        order: 3,
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "entries-ai",
        component: AiSettingsSection,
        order: 20,
      }),
    );
    ctx.inject(["media"], (mediaCtx) => {
      const media = mediaCtx.require("media");
      mediaImagePicker.value = media.ImagePickerDialog;
      mediaCtx.onDispose(() => {
        mediaImagePicker.value = null;
      });
    });
  },
});

export default entriesAdminPlugin;
