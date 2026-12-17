import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import TurnstileSettingsSection from "./TurnstileSettingsSection.vue";

export const turnstileAdminPlugin = defineAdminPlugin({
  id: "turnstile",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(
      admin.addMessages("en", { adminModules: { mod_turnstile: "Turnstile Verification" } }),
    );
    ctx.onDispose(
      admin.addMessages("zh-CN", { adminModules: { mod_turnstile: "Turnstile 人机验证" } }),
    );
    ctx.onDispose(
      admin.addMessages("zh-TW", { adminModules: { mod_turnstile: "Turnstile 人機驗證" } }),
    );
    ctx.onDispose(admin.addMessages("ja", { adminModules: { mod_turnstile: "Turnstile 認証" } }));
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "turnstile-settings",
        component: TurnstileSettingsSection,
        order: 50,
      }),
    );
  },
});

export default turnstileAdminPlugin;
