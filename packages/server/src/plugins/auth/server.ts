import { defineServerPlugin } from "@openrin/plugin-kernel/server";

export const authServerPlugin = defineServerPlugin({
  id: "auth",
  name: "Authentication & Users",
  description: "Session authentication, OAuth, API tokens, users, and initial setup",
  defaultEnabled: true,
  ownedTables: ["users", "oauth_accounts", "sessions", "api_tokens"],
  inject: ["router"],
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/auth", () =>
        import("../../routes/auth.ts").then((m) => m.createAuthRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/auth/oauth", () =>
        import("../../routes/oauth.ts").then((m) => m.createOAuthRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/tokens", () =>
        import("../../routes/tokens.ts").then((m) => m.createTokenRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/users", () =>
        import("../../routes/users.ts").then((m) => m.createUserRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/setup", () =>
        import("../../routes/setup.ts").then((m) => m.createSetupRoutes()),
      ),
    );
  },
});

export default authServerPlugin;
