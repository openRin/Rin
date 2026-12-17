import type {
  AdminSettingsResponse,
  FeatureManifest,
  InferOutput,
  ThemeMetadata,
  UpdateSiteSettingsSchema,
} from "@openrin/contracts";
import {
  parseLockedModuleIds,
  parseSiteSettingsRows,
  resolveBundledModuleStates,
  SETTING_KEYS,
  type SiteSettingBatchEntry,
} from "@openrin/core";
import { renderMarkdownEdgeFallback } from "@openrin/markdown/edge";
import type { AdminSettingsSection, PreserveSecretEntry } from "@openrin/plugin-kernel/server";
import { resolveThemeSettings } from "@openrin/theme-sdk";
import { resolveR2Bucket, resolveWorkersAi } from "../cf-bindings.ts";
import type { RinEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { HOST_SETTINGS_SECTIONS } from "../host-settings-sections.ts";
import type { ServerPluginHost } from "../plugin-host.ts";
import {
  DEFAULT_SITE_FOOTER,
  type StoredSiteFooter,
  validateOriginUrl,
} from "../settings-store.ts";
import { safeJsonParse } from "../utils.ts";

export interface RawSettingRow {
  key: string;
  value_json: string;
  is_public?: number;
}

export async function collectSettingsSections(
  host?: ServerPluginHost,
): Promise<readonly AdminSettingsSection[]> {
  if (!host) return HOST_SETTINGS_SECTIONS;
  const pluginSections = await host.kernel.events.waterfall("admin:settings-sections", []);
  return [...HOST_SETTINGS_SECTIONS, ...pluginSections];
}

export function buildAdminSettingsResponse(params: {
  env: RinEnv;
  byKey: ReadonlyMap<string, string>;
  publicRows: ReadonlyArray<{ key: string; valueJson: string }>;
  sectionsList: readonly AdminSettingsSection[];
  themes: readonly ThemeMetadata[];
  moduleManifests: readonly FeatureManifest[];
  staticLockedIds: readonly string[];
  bundleSig: string;
}): { etag: string; payload: AdminSettingsResponse } {
  const {
    env,
    byKey,
    publicRows,
    sectionsList,
    themes,
    moduleManifests,
    staticLockedIds,
    bundleSig,
  } = params;
  const site = parseSiteSettingsRows(publicRows);
  const r2 = resolveR2Bucket(env);
  const workersAi = resolveWorkersAi(env);
  const lockedIds = parseLockedModuleIds(env.RIN_FORCE_PLUGINS, moduleManifests, staticLockedIds);
  const lockSig = [...lockedIds].sort().join(",");
  const secSig = sectionsList.map((s) => s.id).join(",");
  const etag = `W/"admin-settings-e${site.cacheEpoch}-${r2?.bindingName ?? "none"}-${workersAi?.bindingName ?? "none"}-${bundleSig}-${lockSig}-${secSig}"`;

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

  const envRecord = env as unknown as Record<string, unknown>;
  const sections: Record<string, Record<string, unknown>> = {};
  for (const sec of sectionsList) {
    sections[sec.id] = sec.read({ byKey, env: envRecord });
  }

  return {
    etag,
    payload: {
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
    },
  };
}

export async function collectSiteSettingsPatch(params: {
  input: InferOutput<typeof UpdateSiteSettingsSchema>;
  env: RinEnv;
  reqUrl: string;
  host?: ServerPluginHost;
}): Promise<{
  updates: SiteSettingBatchEntry[];
  preserveSecrets: PreserveSecretEntry[];
  touchedSections: AdminSettingsSection[];
}> {
  const { input, env, reqUrl, host } = params;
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

  const envRecord = env as unknown as Record<string, unknown>;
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
      await sec.write({ input: secInput, env: envRecord, reqUrl, updates, preserveSecrets });
      touchedSections.push(sec);
    }
  }

  return { updates, preserveSecrets, touchedSections };
}
