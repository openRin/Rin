import { loadBlogAdminLocale } from "@openrin/blog-core/i18n/admin-async";
import type { SupportedLocale } from "@openrin/contracts";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { FileText } from "lucide-vue-next";
import { defineAsyncComponent, watch } from "vue";
import AiSettingsSection from "./admin/AiSettingsSection.vue";
import { mediaImagePicker } from "./admin/media-service.ts";

const EntriesSettingsSection = defineAsyncComponent(
  () => import("./admin/EntriesSettingsSection.vue"),
);

export const entriesAdminPlugin = defineAdminPlugin({
  id: "entries",
  inject: { required: ["admin"], optional: ["media"] },
  async apply(ctx) {
    const admin = ctx.require("admin");
    let disposed = false;
    ctx.onDispose(() => {
      disposed = true;
    });

    const ensureLocale = async (rawLocale: string) => {
      const locale = rawLocale as SupportedLocale;
      await loadBlogAdminLocale(locale);
      if (disposed) return;
      // Bump admin-kernel's reactive messagesVersion so Vue views immediately
      // re-read newly registered translations without retaining an empty bucket.
      const disposeBump = admin.addMessages(locale, {});
      disposeBump();
    };

    const stopLocaleWatch = watch(
      () => admin.locale.value,
      (next) => {
        void ensureLocale(next);
      },
    );
    ctx.onDispose(stopLocaleWatch);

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
      }),
    );
    ctx.inject(["media"], (mediaCtx) => {
      const media = mediaCtx.require("media");
      mediaImagePicker.value = media.ImagePickerDialog;
      mediaCtx.onDispose(() => {
        mediaImagePicker.value = null;
      });
    });

    await ensureLocale(admin.locale.value);
  },
});

export default entriesAdminPlugin;
