import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { oauthSettingsSection } from "./settings.ts";

export const oauthGithubServerPlugin = defineServerPlugin({
  id: "oauth-github",
  name: "GitHub OAuth",
  description: "GitHub OAuth sign-in and account linking",
  defaultEnabled: true,
  inject: { required: ["router"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/auth/oauth", () => import("./oauth.ts").then((m) => m.createOAuthRoutes())),
    );
    ctx.on("admin:settings-sections", (sections) => [...sections, oauthSettingsSection]);
  },
});

export default oauthGithubServerPlugin;
