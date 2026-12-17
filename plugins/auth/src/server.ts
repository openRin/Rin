import { SETTING_KEYS } from "@openrin/core";
import { type AdminSettingsSection, defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { StoredTurnstilePublic } from "@openrin/server/turnstile";
import { safeJsonParse } from "@openrin/server/utils";
import { oauthSettingsSection } from "./settings.ts";

const turnstileSettingsSection: AdminSettingsSection = {
  id: "turnstile",
  read({ byKey }) {
    const pub = safeJsonParse<StoredTurnstilePublic>(byKey.get(SETTING_KEYS.TURNSTILE_PUBLIC), {
      enabled: false,
      siteKey: "",
    });
    const secret = safeJsonParse<string>(byKey.get(SETTING_KEYS.TURNSTILE_SECRET), "");
    return {
      enabled: Boolean(pub.enabled),
      siteKey: pub.siteKey ?? "",
      hasSecretKey: Boolean(secret),
    };
  },
  write({ input, updates }) {
    updates.push({
      key: SETTING_KEYS.TURNSTILE_PUBLIC,
      value: {
        enabled: Boolean(input.enabled),
        siteKey: String(input.siteKey ?? "").trim(),
      },
      isPublic: true,
    });
    const nextSecret = String(input.secretKey ?? "").trim();
    if (nextSecret) {
      updates.push({
        key: SETTING_KEYS.TURNSTILE_SECRET,
        value: nextSecret,
        isPublic: false,
      });
    }
  },
};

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
    ctx.on("admin:settings-sections", (sections) => [
      ...sections,
      oauthSettingsSection,
      turnstileSettingsSection,
    ]);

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
