import { loadBlogAdminLocale } from "@openrin/blog-core/i18n/admin-async";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { FileText } from "lucide-vue-next";
import { defineAsyncComponent } from "vue";
import { mediaImagePicker } from "./admin/media-service.ts";
import { loadEntriesAdminLocale } from "./i18n/admin-async.ts";

const AiSettingsSection = defineAsyncComponent(() => import("./admin/AiSettingsSection.vue"));
const EntriesSettingsSection = defineAsyncComponent(
  () => import("./admin/EntriesSettingsSection.vue"),
);

export const entriesAdminPlugin = defineAdminPlugin({
  id: "entries",
  inject: { required: ["admin"], optional: ["media"] },
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadEntriesAdminLocale));
    ctx.onDispose(admin.addLocaleLoader(loadBlogAdminLocale));

    ctx.onDispose(
      admin.addRoute({
        path: "/entries",
        name: "entries",
        component: () => import("./admin/EntriesPage.vue"),
        meta: { titleKey: "admin.entries", skeleton: "list" },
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
        titleKey: "adminSettings.aiSection",
        group: "content",
        keywords: ["ai", "summary", "llm", "workers ai"],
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
