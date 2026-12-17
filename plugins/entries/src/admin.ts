import "./entries.less";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { FileText } from "lucide-vue-next";
import AiSettingsSection from "./AiSettingsSection.vue";
import { mediaImagePicker } from "./media-service.ts";
import RenderUpgradeChip from "./RenderUpgradeChip.vue";
import RenderUpgradeNotice from "./RenderUpgradeNotice.vue";

export const entriesAdminPlugin = defineAdminPlugin({
  id: "entries",
  inject: { required: ["admin"], optional: ["media"] },
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addRoute({
        path: "/entries",
        name: "entries",
        component: () => import("./EntriesPage.vue"),
        meta: { entryType: "post", titleKey: "admin.entries", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/pages",
        name: "pages",
        component: () => import("./EntriesPage.vue"),
        meta: { entryType: "page", titleKey: "admin.pages", skeleton: "list" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/entries/new",
        name: "entry-new",
        component: () => import("./EntryEditorPage.vue"),
        meta: { titleKey: "adminEditor.newEntry", wide: true, skeleton: "editor" },
      }),
    );
    ctx.onDispose(
      admin.addRoute({
        path: "/entries/:id",
        name: "entry-edit",
        component: () => import("./EntryEditorPage.vue"),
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
        id: "entries-ai",
        component: AiSettingsSection,
        order: 20,
      }),
    );
    ctx.onDispose(
      admin.addSlot("header:actions", {
        id: "entries-render-upgrade-chip",
        component: RenderUpgradeChip,
        order: 20,
      }),
    );
    ctx.onDispose(
      admin.addSlot("shell:notices", {
        id: "entries-render-upgrade-notice",
        component: RenderUpgradeNotice,
        order: 30,
      }),
    );
    ctx.on("admin:refresh-notices", ({ force }) =>
      import("./render-version.ts").then((m) => m.checkStaleRenders({ force, autoPrompt: true })),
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
