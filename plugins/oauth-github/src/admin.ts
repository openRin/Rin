import { defineAdminPlugin } from "@openrin/plugin-kernel/admin";
import OAuthSettingsSection from "./OAuthSettingsSection.vue";

export const oauthGithubAdminPlugin = defineAdminPlugin({
  id: "oauth-github",
  inject: ["admin"],
  apply(ctx) {
    const admin = ctx.require("admin");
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
