import type {
  InferOutput,
  PluginOrphanDataDTO,
  PluginPurgeResultDTO,
  PluginRuntimeInfoDTO,
  ThemeMetadata,
} from "@openrin/contracts";
import { PLUGIN_ID_REGEX, PluginConfigUpdateSchema } from "@openrin/contracts";
import {
  DEFAULT_PUBLIC_SITE_CONFIG,
  parseLockedModuleIds,
  resolveModuleStates,
  SETTING_KEYS,
  upsertSiteSettingsWithEpochBump,
} from "@openrin/core";
import {
  createPluginKvStore,
  inspectPluginData,
  listOrphanedPluginIds,
  listOwnedPluginTables,
  purgePluginStorage,
} from "@openrin/db";
import { getMigrationStatus } from "@openrin/db/migrations";
import {
  maskSecretFields,
  mergeSecretConfigUpdate,
  resolvePluginConfig,
  serializePluginConfigSchema,
  validatePluginConfig,
} from "@openrin/plugin-kernel/schema";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { invalidateFeatureStatesCache } from "../middleware/feature.ts";
import { invalidateServerPluginSnapshot, type ServerPluginHost } from "../plugin-host.ts";
import { Router } from "../router.ts";
import { safeJsonParse } from "../utils.ts";

async function readPluginConfigsMap(
  db: D1Database,
): Promise<Record<string, Record<string, unknown>>> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.PLUGIN_CONFIGS)
      .first<{ value_json?: string }>();
    if (!row?.value_json) return {};
    const parsed = safeJsonParse<unknown>(row.value_json, {});
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, Record<string, unknown>>)
      : {};
  } catch {
    return {};
  }
}

async function readModuleOverrides(db: D1Database): Promise<Partial<Record<string, boolean>>> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.MODULES_STATES)
      .first<{ value_json?: string }>();
    if (!row?.value_json) return {};
    const parsed = safeJsonParse<unknown>(row.value_json, {});
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Partial<Record<string, boolean>>)
      : {};
  } catch {
    return {};
  }
}

export function createAdminPluginRuntimeRoutes(
  host: ServerPluginHost,
  themes: readonly ThemeMetadata[] = [],
) {
  const app = new Router<ServerEnv>();

  app.get("/runtime", requirePermission("site:manage"), async (c) => {
    const rawDb = c.get("rawDb");
    const manifests = host.getAllManifests();
    const lockedIds = parseLockedModuleIds(c.env.RIN_FORCE_PLUGINS, manifests);
    const [overrides, configsMap, migStatus, activeThemeRow] = await Promise.all([
      readModuleOverrides(rawDb),
      readPluginConfigsMap(rawDb),
      getMigrationStatus(rawDb, host.getAllMigrations()),
      rawDb
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.THEME_ACTIVE)
        .first<{ value_json?: string }>()
        .catch(() => null),
    ]);
    const states = resolveModuleStates(overrides, manifests, lockedIds);
    const snapshot = host.reconciler.snapshot(states);
    const pendingSet = new Set(migStatus.pending);

    const parsedActiveThemeId = activeThemeRow?.value_json
      ? safeJsonParse<string>(activeThemeRow.value_json, DEFAULT_PUBLIC_SITE_CONFIG.activeThemeId)
      : DEFAULT_PUBLIC_SITE_CONFIG.activeThemeId;
    const activeThemeId = themes.some((t) => t.id === parsedActiveThemeId)
      ? parsedActiveThemeId
      : (themes[0]?.id ?? DEFAULT_PUBLIC_SITE_CONFIG.activeThemeId);

    const serverPlugins: PluginRuntimeInfoDTO[] = await Promise.all(
      snapshot.map(async (item) => {
        const entry = host.entries.get(item.id)!;
        const schema = entry.loadConfigSchema ? await entry.loadConfigSchema() : [];
        const rawCfg = configsMap[item.id] ?? {};
        const ownedTables = await listOwnedPluginTables(rawDb, item.id);
        const pendingMigrations = (entry.migrations ?? [])
          .map((m) => `plugin:${item.id}:${m.name}`)
          .filter((name) => pendingSet.has(name));

        return {
          id: item.id,
          kind: "plugin",
          name: entry.manifest.name,
          description: entry.manifest.description,
          ...(entry.manifest.i18n ? { i18n: entry.manifest.i18n } : {}),
          version: entry.manifest.version || (entry.manifest.community ? undefined : "1.0.0"),
          community: Boolean(entry.manifest.community),
          locked: lockedIds.has(item.id),
          enabled: item.enabled,
          state: item.state,
          ...(item.error ? { error: item.error } : {}),
          providedServices: [...item.providedServices],
          requiredServices: [...item.requiredServices],
          optionalServices: [...item.optionalServices],
          ownedTables,
          pendingMigrations,
          configSchema: serializePluginConfigSchema(schema) as unknown[],
          config: maskSecretFields(schema, rawCfg),
        };
      }),
    );

    const existingIds = new Set(serverPlugins.map((p) => p.id));
    const themePlugins: PluginRuntimeInfoDTO[] = themes
      .filter((theme) => !existingIds.has(theme.id))
      .map((theme) => {
        const isActive = theme.id === activeThemeId;
        return {
          id: theme.id,
          kind: "theme",
          name: theme.name,
          description: theme.description,
          ...(theme.i18n ? { i18n: theme.i18n } : {}),
          version: theme.version || (theme.id === "classic" ? "1.0.0" : undefined),
          community: theme.id !== "classic",
          locked: theme.id === "classic",
          enabled: isActive,
          state: isActive ? "active" : "disabled",
          providedServices: [],
          requiredServices: [],
          optionalServices: [],
          ownedTables: [],
          pendingMigrations: [],
          configSchema: [],
          config: {},
        };
      });

    const plugins: PluginRuntimeInfoDTO[] = [...serverPlugins, ...themePlugins];

    const knownIds = new Set([...host.entries.keys(), ...themes.map((t) => t.id)]);
    const orphanIds = await listOrphanedPluginIds(rawDb, knownIds, Object.keys(configsMap));
    const orphans: PluginOrphanDataDTO[] = await Promise.all(
      orphanIds.map(async (id) => {
        const inspected = await inspectPluginData(rawDb, id, Boolean(configsMap[id]));
        return {
          pluginId: id,
          tables: inspected.tables.map((t) => t.name),
          kvCount: inspected.kvCount,
          hasConfig: inspected.hasConfig,
          migrationCount: inspected.migrationNames.length,
        };
      }),
    );

    return c.json({ plugins, orphans });
  });

  app.put(
    "/:id/config",
    requirePermission("site:manage"),
    validateJson(PluginConfigUpdateSchema, "settings.invalidPayload"),
    async (c) => {
      const id = c.req.param("id");
      const entry = host.entries.get(id);
      if (!entry) {
        throw new AppError("NOT_FOUND", 404, `Plugin "${id}" not found`);
      }

      const schema = entry.loadConfigSchema ? await entry.loadConfigSchema() : [];
      const rawDb = c.get("rawDb");
      const input = c.req.valid<InferOutput<typeof PluginConfigUpdateSchema>>("json");
      const configsMap = await readPluginConfigsMap(rawDb);
      const previous = configsMap[id] ?? {};
      const merged = mergeSecretConfigUpdate(schema, previous, input.config);

      if (schema.length > 0) {
        const checked = validatePluginConfig(schema, merged);
        if (!checked.ok) {
          throw new AppError("VALIDATION_ERROR", 400, checked.issues.join("; "));
        }
        configsMap[id] = checked.value;
      } else {
        configsMap[id] = merged;
      }

      const cacheEpoch = await upsertSiteSettingsWithEpochBump(rawDb, [
        { key: SETTING_KEYS.PLUGIN_CONFIGS, value: configsMap, isPublic: false },
      ]);

      invalidateFeatureStatesCache(c.env.DB);
      invalidateServerPluginSnapshot(c.env.DB);
      await host.reconcile(c.env, c.env.DB);

      return c.json({
        ok: true,
        pluginId: id,
        config: maskSecretFields(schema, resolvePluginConfig(schema, configsMap[id])),
        cacheEpoch,
      });
    },
  );

  app.get("/:id/purge-preview", requirePermission("site:manage"), async (c) => {
    const id = c.req.param("id");
    if (!PLUGIN_ID_REGEX.test(id)) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid plugin id");
    }
    const rawDb = c.get("rawDb");
    const configsMap = await readPluginConfigsMap(rawDb);
    const preview = await inspectPluginData(rawDb, id, Boolean(configsMap[id]));
    return c.json(preview);
  });

  app.delete("/:id/data", requirePermission("site:manage"), async (c) => {
    const id = c.req.param("id");
    if (!PLUGIN_ID_REGEX.test(id)) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid plugin id");
    }
    const rawDb = c.get("rawDb");
    const manifests = host.getAllManifests();
    const lockedIds = parseLockedModuleIds(c.env.RIN_FORCE_PLUGINS, manifests);
    if (lockedIds.has(id)) {
      throw new AppError("BAD_REQUEST", 400, "Locked plugins cannot be purged");
    }

    const overrides = await readModuleOverrides(rawDb);
    const states = resolveModuleStates(overrides, manifests, lockedIds);
    if (host.entries.has(id) && states[id]) {
      throw new AppError("BAD_REQUEST", 400, "Disable the plugin before purging its data");
    }

    const entry = host.entries.get(id);
    if (entry) {
      try {
        const def = await entry.load();
        if (def.onUninstall) {
          await def.onUninstall({
            db: rawDb as never,
            kv: createPluginKvStore(rawDb, id),
          });
        }
      } catch (err) {
        console.warn(`[plugin:${id}] onUninstall hook failed:`, err);
      }
    }

    const purged = await purgePluginStorage(rawDb, id);
    const configsMap = await readPluginConfigsMap(rawDb);
    const hadConfig = Boolean(configsMap[id]);
    if (hadConfig) {
      delete configsMap[id];
    }
    const nextOverrides = { ...overrides };
    if (host.entries.has(id)) {
      nextOverrides[id] = false;
    } else {
      delete nextOverrides[id];
    }

    const cacheEpoch = await upsertSiteSettingsWithEpochBump(rawDb, [
      { key: SETTING_KEYS.PLUGIN_CONFIGS, value: configsMap, isPublic: false },
      { key: SETTING_KEYS.MODULES_STATES, value: nextOverrides, isPublic: true },
    ]);

    invalidateFeatureStatesCache(c.env.DB);
    invalidateServerPluginSnapshot(c.env.DB);
    await host.reconcile(c.env, c.env.DB);

    const result: PluginPurgeResultDTO = {
      ok: true,
      pluginId: id,
      droppedTables: purged.droppedTables,
      deletedKvRows: purged.deletedKvRows,
      clearedConfig: hadConfig,
      clearedMigrations: purged.clearedMigrations,
      cacheEpoch,
    };
    return c.json(result);
  });

  return app;
}
