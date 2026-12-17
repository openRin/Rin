import {
  type AdminSettingsResponse,
  BUILTIN_FEATURE_MANIFESTS,
  type FeatureManifest,
  type InferOutput,
  type ThemeMetadata,
  UpdateSiteSettingsSchema,
} from "@openrin/contracts";
import {
  parseCacheEpochFromBatchResult,
  parseLockedModuleIds,
  parseSiteSettingsRows,
  prepareCacheEpochBumpStatement,
  resolveBundledModuleStates,
  SETTING_KEYS,
  type SiteSettingBatchEntry,
} from "@openrin/core";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import type { AdminSettingsSection, PreserveSecretEntry } from "@openrin/plugin-kernel/server";
import { resolveThemeSettings } from "@openrin/theme-sdk";
import { resolveR2Bucket, resolveWorkersAi } from "../cf-bindings.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { HOST_SETTINGS_SECTIONS } from "../host-settings-sections.ts";
import { requirePermission } from "../middleware/auth.ts";
import { invalidateCorsOriginsCache } from "../middleware/cors.ts";
import type { ServerPluginHost } from "../plugin-host.ts";
import { Router } from "../router.ts";
import {
  DEFAULT_SITE_FOOTER,
  DEFAULT_STORAGE_S3,
  type StoredSiteFooter,
  type StoredStorageConfig,
  validateOriginUrl,
} from "../settings-store.ts";
import { normalizeHttpUrl } from "../storage.ts";
import { safeJsonParse } from "../utils.ts";
import { invalidateMetaSettingCaches } from "./meta.ts";

interface RawSettingRow {
  key: string;
  value_json: string;
  is_public?: number;
}

async function collectSettingsSections(
  host?: ServerPluginHost,
): Promise<readonly AdminSettingsSection[]> {
  if (!host) return HOST_SETTINGS_SECTIONS;
  const pluginSections = await host.kernel.events.waterfall("admin:settings-sections", []);
  return [...HOST_SETTINGS_SECTIONS, ...pluginSections];
}

export function createAdminSettingsRoutes(
  themes: readonly ThemeMetadata[] = [],
  moduleManifests: readonly FeatureManifest[] = BUILTIN_FEATURE_MANIFESTS,
  staticLockedIds: readonly string[] = [],
  host?: ServerPluginHost,
) {
  const app = new Router<ServerEnv>();
  const bundleSig = `${themes.map((t) => `${t.id}@${t.version}`).join(",")}|${moduleManifests.map((m) => m.id).join(",")}`;

  app.get("/", requirePermission("site:manage"), async (c) => {
    const rawDb = c.get("rawDb");
    const timing = c.get("timing");

    const rows = await timing.time("settings_read", async () => {
      const res = await rawDb
        .prepare("SELECT key, value_json, is_public FROM site_settings")
        .all<RawSettingRow>();
      return res.results ?? [];
    });

    const publicRows: Array<{ key: string; valueJson: string }> = [];
    const byKey = new Map<string, string>();
    for (const row of rows) {
      byKey.set(row.key, row.value_json);
      if (row.is_public) {
        publicRows.push({ key: row.key, valueJson: row.value_json });
      }
    }

    host?.primeSnapshotFromSettingsMap(c.env, rawDb, byKey);
    const sectionsList = await collectSettingsSections(host);

    const site = parseSiteSettingsRows(publicRows);
    const r2 = resolveR2Bucket(c.env);
    const workersAi = resolveWorkersAi(c.env);
    const lockedIds = parseLockedModuleIds(
      c.env.RIN_FORCE_PLUGINS,
      moduleManifests,
      staticLockedIds,
    );
    const lockSig = [...lockedIds].sort().join(",");
    const secSig = sectionsList.map((s) => s.id).join(",");
    const etag = `W/"admin-settings-e${site.cacheEpoch}-${r2?.bindingName ?? "none"}-${workersAi?.bindingName ?? "none"}-${bundleSig}-${lockSig}-${secSig}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (c.req.header("If-None-Match") === etag) {
      return c.body(null, 304);
    }

    const corsOrigins = safeJsonParse<string[]>(byKey.get(SETTING_KEYS.ADMIN_CORS_ORIGINS), []);
    const siteFooter = safeJsonParse<StoredSiteFooter>(
      byKey.get(SETTING_KEYS.SITE_FOOTER),
      DEFAULT_SITE_FOOTER,
    );

    const activeTheme = themes.find((t) => t.id === site.activeThemeId) ?? themes[0];
    const resolvedThemeSettings = activeTheme
      ? resolveThemeSettings(activeTheme.settingsSchema, site.themeSettings)
      : site.themeSettings;
    const effectiveManifests = moduleManifests.map((m) =>
      lockedIds.has(m.id) ? { ...m, locked: true } : m,
    );

    const envRecord = c.env as unknown as Record<string, unknown>;
    const sections: Record<string, Record<string, unknown>> = {};
    for (const sec of sectionsList) {
      sections[sec.id] = sec.read({ byKey, env: envRecord });
    }

    const payload: AdminSettingsResponse = {
      siteName: site.siteName,
      siteDescription: site.siteDescription,
      siteAvatar: site.siteAvatar,
      siteFavicon: site.siteFavicon ?? "",
      siteFooter: siteFooter.footerMd ?? "",
      pageSize: site.pageSize,
      i18n: site.i18n,
      activeThemeId: activeTheme?.id ?? site.activeThemeId,
      themeSettings: resolvedThemeSettings,
      themes: [...themes],
      modules: resolveBundledModuleStates(site.modules, moduleManifests, lockedIds),
      moduleManifests: effectiveManifests,
      corsOrigins,
      sections,
    };

    return c.json(payload);
  });

  app.patch(
    "/",
    requirePermission("site:manage"),
    validateJson(UpdateSiteSettingsSchema, "settings.invalidPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const timing = c.get("timing");
      const input = c.req.valid<InferOutput<typeof UpdateSiteSettingsSchema>>("json");

      const updates: SiteSettingBatchEntry[] = [];
      const preserveSecrets: PreserveSecretEntry[] = [];

      if (input.siteName !== undefined) {
        updates.push({ key: SETTING_KEYS.SITE_NAME, value: input.siteName, isPublic: true });
      }
      if (input.siteDescription !== undefined) {
        updates.push({
          key: SETTING_KEYS.SITE_DESCRIPTION,
          value: input.siteDescription,
          isPublic: true,
        });
      }
      if (input.siteAvatar !== undefined) {
        updates.push({ key: SETTING_KEYS.SITE_AVATAR, value: input.siteAvatar, isPublic: true });
      }
      if (input.siteFavicon !== undefined) {
        updates.push({ key: SETTING_KEYS.SITE_FAVICON, value: input.siteFavicon, isPublic: true });
      }
      if (input.siteFooter !== undefined) {
        const footerMd = input.siteFooter;
        const footerHtml = footerMd.trim()
          ? (await renderMarkdownEdgeFallback(footerMd)).renderedHtml
          : "";
        updates.push({
          key: SETTING_KEYS.SITE_FOOTER,
          value: { footerMd, footerHtml },
          isPublic: true,
        });
      }
      if (input.pageSize !== undefined) {
        updates.push({ key: SETTING_KEYS.SITE_PAGE_SIZE, value: input.pageSize, isPublic: true });
      }
      if (input.i18n !== undefined) {
        const enabled = input.i18n.enabledLocales.includes(input.i18n.defaultLocale)
          ? input.i18n.enabledLocales
          : [input.i18n.defaultLocale, ...input.i18n.enabledLocales];
        updates.push({
          key: SETTING_KEYS.I18N_CONFIG,
          value: { ...input.i18n, enabledLocales: enabled },
          isPublic: true,
        });
      }
      if (input.corsOrigins !== undefined) {
        const normalized = [...new Set(input.corsOrigins.map(validateOriginUrl))];
        updates.push({ key: SETTING_KEYS.ADMIN_CORS_ORIGINS, value: normalized, isPublic: false });
      }

      const envRecord = c.env as unknown as Record<string, unknown>;
      const touchedSections: AdminSettingsSection[] = [];
      const sectionEntries = Object.entries(input.sections ?? {});
      if (sectionEntries.length > 0) {
        const sectionsList = await collectSettingsSections(host);
        const byId = new Map(sectionsList.map((s) => [s.id, s]));
        for (const [secId, secInput] of sectionEntries) {
          const sec = byId.get(secId);
          if (!sec || !secInput || typeof secInput !== "object" || Array.isArray(secInput)) {
            throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
          }
          await sec.write({
            input: secInput,
            env: envRecord,
            reqUrl: c.req.url,
            updates,
            preserveSecrets,
          });
          touchedSections.push(sec);
        }
      }

      let prevAccessHost: string | undefined;
      if (input.sections?.storage !== undefined) {
        const prevRow = await rawDb
          .prepare("SELECT value_json FROM site_settings WHERE key = ?")
          .bind(SETTING_KEYS.STORAGE_S3)
          .first<{ value_json: string }>();
        const prevCfg = safeJsonParse<StoredStorageConfig>(prevRow?.value_json, DEFAULT_STORAGE_S3);
        prevAccessHost = normalizeHttpUrl(prevCfg.s3AccessHost ?? "");
      }

      const cacheEpoch = await timing.time(
        "settings_write",
        async () => {
          const nowIso = new Date().toISOString();
          const stmts = [
            ...updates.map((entry) =>
              rawDb
                .prepare(
                  "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, is_public = excluded.is_public, updated_at = excluded.updated_at",
                )
                .bind(entry.key, JSON.stringify(entry.value), entry.isPublic ? 1 : 0, nowIso),
            ),
            ...preserveSecrets.map((entry) => {
              if (!/^[a-zA-Z0-9_]+$/.test(entry.secretField)) {
                throw new AppError("VALIDATION_ERROR", 400, "settings.invalidPayload");
              }
              return rawDb
                .prepare(
                  `INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = json_set(excluded.value_json, '$.${entry.secretField}', COALESCE(json_extract(site_settings.value_json, '$.${entry.secretField}'), '')), is_public = excluded.is_public, updated_at = excluded.updated_at`,
                )
                .bind(entry.key, JSON.stringify(entry.value), nowIso);
            }),
            prepareCacheEpochBumpStatement(rawDb, nowIso),
          ];
          const results = await rawDb.batch(stmts);
          return parseCacheEpochFromBatchResult(results[results.length - 1]);
        },
        `${updates.length + preserveSecrets.length} keys`,
      );

      if (input.corsOrigins !== undefined) {
        invalidateCorsOriginsCache(c.env.DB);
      }
      if (input.siteFavicon !== undefined) {
        invalidateMetaSettingCaches(c.env.DB);
      }
      for (const sec of touchedSections) {
        try {
          await sec.afterWrite?.({ env: envRecord, db: c.env.DB });
        } catch (err) {
          console.error(`[settings:${sec.id}] afterWrite failed:`, err);
        }
      }

      let mediaUrlRewriteQueued = false;
      if (input.sections?.storage !== undefined) {
        const storageUpdate =
          updates.find((u) => u.key === SETTING_KEYS.STORAGE_S3)?.value ??
          preserveSecrets.find((p) => p.key === SETTING_KEYS.STORAGE_S3)?.value;
        const nextAccessHost = normalizeHttpUrl(
          String((storageUpdate as { s3AccessHost?: unknown } | undefined)?.s3AccessHost ?? ""),
        );
        if (prevAccessHost !== undefined && prevAccessHost !== nextAccessHost) {
          try {
            const rewriteRes = (await c.get("pluginHost")?.kernel.emit.bail(
              "media:start-url-rewrite" as never,
              {
                db: rawDb,
                env: c.env,
                opts: {
                  targetHost: nextAccessHost,
                  oldHosts: prevAccessHost ? [prevAccessHost] : [],
                  siteOrigin: c.env.SITE_ORIGIN?.trim() || new URL(c.req.url).origin,
                },
              } as never,
            )) as { queued?: boolean } | undefined;
            mediaUrlRewriteQueued = Boolean(rewriteRes?.queued);
          } catch (err) {
            console.error("[settings:storage] failed to start media URL rewrite job:", err);
          }
        }
      }

      return c.json({
        ok: true,
        cacheEpoch,
        ...(mediaUrlRewriteQueued ? { mediaUrlRewriteQueued } : {}),
      });
    },
  );

  return app;
}
