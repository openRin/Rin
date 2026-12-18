import { onApiResponse } from "@openrin/admin-runtime";
import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import MirrorSystemNotice from "./admin/MirrorSystemNotice.vue";
import R2CacheSettingsSection from "./admin/R2CacheSettingsSection.vue";
import SiteMirrorSettingsSection from "./admin/SiteMirrorSettingsSection.vue";
import { loadMirrorStatus, markMirrorNeedsRebuild } from "./admin/use-mirror-sync.ts";

export const r2MirrorAdminPlugin = defineAdminPlugin({
  id: "r2-mirror",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addMessages("en", { adminModules: { mod_r2_mirror: "R2 Site Mirror" } }));
    ctx.onDispose(admin.addMessages("zh-CN", { adminModules: { mod_r2_mirror: "R2 站点镜像" } }));
    ctx.onDispose(admin.addMessages("zh-TW", { adminModules: { mod_r2_mirror: "R2 站點鏡像" } }));
    ctx.onDispose(admin.addMessages("ja", { adminModules: { mod_r2_mirror: "R2 サイトミラー" } }));
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "site-mirror",
        component: SiteMirrorSettingsSection,
        order: 5,
      }),
    );
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "r2-cache",
        component: R2CacheSettingsSection,
        order: 8,
      }),
    );
    ctx.onDispose(
      admin.addSlot("shell:notices", {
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
