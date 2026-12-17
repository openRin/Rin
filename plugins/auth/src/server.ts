import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { oauthSettingsSection } from "./settings.ts";

export const authServerPlugin = defineServerPlugin({
  id: "auth",
  name: "Authentication & Users",
  description: "Session authentication, OAuth, API tokens, users, and initial setup",
  defaultEnabled: true,
  ownedTables: ["users", "oauth_accounts", "sessions", "api_tokens"],
  inject: { required: ["router"], optional: ["cron"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/auth", () => import("./auth.ts").then((m) => m.createAuthRoutes())),
    );
    ctx.onDispose(
      router.lazy("/v1/auth/oauth", () => import("./oauth.ts").then((m) => m.createOAuthRoutes())),
    );
    ctx.onDispose(
      router.lazy("/v1/tokens", () => import("./tokens.ts").then((m) => m.createTokenRoutes())),
    );
    ctx.onDispose(
      router.lazy("/v1/users", () => import("./users.ts").then((m) => m.createUserRoutes())),
    );
    ctx.onDispose(
      router.lazy("/v1/setup", () => import("./setup.ts").then((m) => m.createSetupRoutes())),
    );
    ctx.on("admin:settings-sections", (sections) => [...sections, oauthSettingsSection]);

    ctx.inject(["cron"], (cronCtx) => {
      const cron = cronCtx.require("cron");
      cronCtx.onDispose(
        cron.register("auth:prune-sessions", async (cCtx) => {
          const nowIso = new Date().toISOString();
          await (cCtx.db as unknown as D1Database)
            .prepare("DELETE FROM sessions WHERE expires_at < ?")
            .bind(nowIso)
            .run()
            .catch(() => {});
        }),
      );
    });
  },
});

export default authServerPlugin;
