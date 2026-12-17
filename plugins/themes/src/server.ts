import { type InferOutput, type ThemeMetadata, UpdateThemeSchema } from "@openrin/contracts";
import { SETTING_KEYS, upsertSiteSettingsWithEpochBump } from "@openrin/core";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { Router, type ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { AppError, validateJson } from "@openrin/server/errors";
import { resolveThemeSettings } from "@openrin/theme-sdk";

export function createAdminThemeRoutes(getThemes: () => readonly ThemeMetadata[]) {
  const app = new Router<ServerEnv>();

  app.patch(
    "/",
    requirePermission("site:manage"),
    validateJson(UpdateThemeSchema, "settings.invalidThemePayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateThemeSchema>>("json");
      const themes = getThemes();
      const matched = themes.find((t) => t.id === input.activeThemeId);
      if (!matched) {
        throw new AppError("NOT_FOUND", 404, "settings.themeNotRegistered", {
          params: { themeId: input.activeThemeId },
        });
      }

      const sanitized = resolveThemeSettings(matched.settingsSchema, input.themeSettings);
      const cacheEpoch = await timing.time("theme_write", () =>
        upsertSiteSettingsWithEpochBump(rawDb, [
          { key: SETTING_KEYS.THEME_ACTIVE, value: matched.id, isPublic: true },
          {
            key: `${SETTING_KEYS.THEME_SETTINGS_PREFIX}${matched.id}`,
            value: sanitized,
            isPublic: true,
          },
        ]),
      );

      return c.json({
        ok: true,
        activeThemeId: matched.id,
        themeSettings: sanitized,
        cacheEpoch,
      });
    },
  );

  return app;
}

export const themesServerPlugin = defineServerPlugin({
  id: "themes",
  name: "Themes & Appearance",
  description: "Theme switcher, appearance settings, and dashboard theme summary",
  defaultEnabled: true,
  inject: { required: ["router"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/theme", () =>
        Promise.resolve(
          createAdminThemeRoutes(
            () => (ctx.service("themes") as readonly ThemeMetadata[] | undefined) ?? [],
          ),
        ),
      ),
    );
  },
});

export default themesServerPlugin;
