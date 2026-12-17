import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import OAuthSettingsSection from "./OAuthSettingsSection.vue";

export const oauthGithubAdminPlugin = defineAdminPlugin({
  id: "oauth-github",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
    ctx.onDispose(admin.addMessages("en", { adminModules: { mod_oauth_github: "GitHub OAuth" } }));
    ctx.onDispose(
      admin.addMessages("zh-CN", { adminModules: { mod_oauth_github: "GitHub OAuth 登录" } }),
    );
    ctx.onDispose(
      admin.addMessages("zh-TW", { adminModules: { mod_oauth_github: "GitHub OAuth 登入" } }),
    );
    ctx.onDispose(admin.addMessages("ja", { adminModules: { mod_oauth_github: "GitHub OAuth" } }));
    ctx.onDispose(
      admin.addSlot("settings:sections", {
        id: "oauth-github-settings",
        component: OAuthSettingsSection,
        order: 55,
      }),
    );
  },
});

export default oauthGithubAdminPlugin;
