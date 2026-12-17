import {
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type InferOutput,
  type ThemeMetadata,
  UpdateModulesSchema,
  UpdateThemeSchema,
} from "@openrin/contracts";
import {
  parseCacheEpochFromBatchResult,
  parseLockedModuleIds,
  prepareCacheEpochBumpStatement,
  resolveModuleStates,
  SETTING_KEYS,
  upsertSiteSettingsWithEpochBump,
} from "@openrin/core";
import { resolveThemeSettings } from "@openrin/theme-sdk";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { invalidateServerPluginSnapshot, type ServerPluginHost } from "../plugin-host.ts";
import { Router } from "../router.ts";
import { safeJsonParse } from "../utils.ts";
import { invalidateMetaSettingCaches } from "./meta.ts";

export function createAdminSystemRoutes(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS,
  staticLockedIds: readonly string[] = [],
  host?: ServerPluginHost,
) {
  const app = new Router<ServerEnv>();
  const extraManifests = moduleManifests.filter((m) => m.community);
  const knownModuleIds = new Set(moduleManifests.map((m) => m.id));

  app.patch(
    "/modules",
    requirePermission("modules:manage"),
    validateJson(UpdateModulesSchema, "settings.invalidModulesPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateModulesSchema>>("json");

      const lockedIds = parseLockedModuleIds(
        c.env.RIN_FORCE_PLUGINS,
        moduleManifests,
        staticLockedIds,
      );
      for (const [id, enabled] of Object.entries(input.modules)) {
        if (!knownModuleIds.has(id)) {
          throw new AppError("BAD_REQUEST", 400, "settings.unknownModule", {
            params: { id },
          });
        }
        if (!enabled && lockedIds.has(id)) {
          throw new AppError("FORBIDDEN", 403, "settings.moduleLocked", {
            params: { id },
          });
        }
      }

      const nowIso = new Date().toISOString();
      const forcedPatch: Record<string, boolean> = { ...input.modules };
      for (const id of lockedIds) {
        forcedPatch[id] = true;
      }
      const defaultMerged = resolveModuleStates(forcedPatch, extraManifests, lockedIds);
      const patchJson = JSON.stringify(forcedPatch);
      const batchResults = await timing.time("modules_write", () =>
        rawDb.batch([
          rawDb
            .prepare(
              "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_patch(COALESCE(site_settings.value_json, '{}'), ?), is_public = 1, updated_at = excluded.updated_at RETURNING value_json",
            )
            .bind(SETTING_KEYS.MODULES_STATES, JSON.stringify(defaultMerged), nowIso, patchJson),
          prepareCacheEpochBumpStatement(rawDb, nowIso),
        ]),
      );

      const rawValue = (batchResults[0]?.results?.[0] as { value_json?: string } | undefined)
        ?.value_json;
      const merged = resolveModuleStates(
        safeJsonParse<Record<string, boolean>>(rawValue, defaultMerged),
        extraManifests,
        lockedIds,
      );
      const cacheEpoch = parseCacheEpochFromBatchResult(batchResults[1]);
      invalidateServerPluginSnapshot(c.env.DB);
      if (host) {
        const newlyEnabledMigs = host
          .getAllMigrations()
          .filter((m) => m.pluginId && merged[m.pluginId]);
        if (newlyEnabledMigs.length > 0) {
          const { applyPendingMigrations } = await import("@openrin/db/migrations");
          await applyPendingMigrations(rawDb, newlyEnabledMigs);
        }
        await host.reconcile(c.env, c.get("db"));
      }
      return c.json({ ok: true, modules: merged, cacheEpoch });
    },
  );

  app.patch(
    "/theme",
    requirePermission("site:manage"),
    validateJson(UpdateThemeSchema, "settings.invalidThemePayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateThemeSchema>>("json");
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

  app.get("/migrations", requirePermission("site:manage"), async (c) => {
    const { getMigrationStatus } = await import("@openrin/db/migrations");
    const status = await getMigrationStatus(c.get("rawDb"), host?.getAllMigrations());
    return c.json(status);
  });

  app.post("/migrations/apply", requirePermission("site:manage"), async (c) => {
    const { applyPendingMigrations } = await import("@openrin/db/migrations");
    const result = await applyPendingMigrations(c.get("rawDb"), host?.getAllMigrations());
    invalidateServerPluginSnapshot(c.env.DB);
    invalidateMetaSettingCaches(c.env.DB);
    return c.json(result);
  });

  return app;
}
