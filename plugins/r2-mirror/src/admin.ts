import { onApiResponse } from "@openrin/admin-runtime";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import { defineAsyncComponent } from "vue";
import { loadMirrorStatus, markMirrorNeedsRebuild } from "./admin/use-mirror-sync.ts";
import { loadR2MirrorAdminLocale } from "./i18n/admin-async.ts";

const MirrorSystemNotice = defineAsyncComponent(() => import("./admin/MirrorSystemNotice.vue"));
const SiteMirrorSettingsSection = defineAsyncComponent(
  () => import("./admin/SiteMirrorSettingsSection.vue"),
);

export const r2MirrorAdminPlugin = defineAdminPlugin({
  id: "r2-mirror",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addLocaleLoader(loadR2MirrorAdminLocale));
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "site-mirror",
        component: SiteMirrorSettingsSection,
        order: 5,
        titleKey: "adminSettings.mirrorSection",
        group: "performance",
        keywords: [
          "mirror",
          "static",
          "cache",
          "r2",
          "cache-control",
          "cdn",
          "html",
          "feeds",
          "media",
        ],
      }),
    );
    ctx.onDispose(
      admin.addSlot("root:overlay", {
        id: "mirror-notice",
        component: MirrorSystemNotice,
        order: 20,
      }),
    );
    ctx.onDispose(
      onApiResponse((res) => {
        if (res.headers.get("X-Rin-Mirror-Rebuild-Required") === "1") {
          markMirrorNeedsRebuild();
        }
      }),
    );
    ctx.on("admin:refresh-notices", async ({ isAdmin, force }) => {
      if (isAdmin) {
        await loadMirrorStatus(force);
      }
    });
  },
});

export default r2MirrorAdminPlugin;
