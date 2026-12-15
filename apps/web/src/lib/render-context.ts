import { env } from "cloudflare:workers";
import { createPublicCacheHeaders, DirectDataProvider } from "@rin/core";
import { createTranslator, resolveLocaleFromPath } from "@rin/i18n";
import type { RinEnv } from "@rin/server";
import {
  buildThemeLocaleLinks,
  buildThemeNavItems,
  resolveActiveTheme,
  resolveThemeSettings,
  type ThemeSiteViewModel,
} from "@rin/theme-sdk";
import { REGISTERED_THEMES } from "../../rin.config.ts";

import { getCachedSiteContext } from "./isolate-cache.ts";

export async function createRenderContext(pathname: string) {
  const workerEnv = env as unknown as RinEnv;
  const provider = new DirectDataProvider(workerEnv.DB);
  const site = await getCachedSiteContext(provider);
  const resolvedLocale = resolveLocaleFromPath(
    pathname,
    site.i18n.enabledLocales,
    site.i18n.defaultLocale,
  );
  const theme = resolveActiveTheme(REGISTERED_THEMES, site.activeThemeId);
  const themeSettings = resolveThemeSettings(theme.settingsSchema, site.themeSettings);
  const t = createTranslator(resolvedLocale.locale);
  const embeddedAdminEnabled = workerEnv.RIN_DISABLE_EMBEDDED_ADMIN !== "true";

  const siteViewModel: ThemeSiteViewModel = {
    siteName: site.siteName,
    siteDescription: site.siteDescription,
    siteAvatar: site.siteAvatar,
    initialized: site.initialized,
    embeddedAdminEnabled,
    locale: resolvedLocale.locale,
    defaultLocale: site.i18n.defaultLocale,
    enabledLocales: site.i18n.enabledLocales,
    localeLinks: buildThemeLocaleLinks(site, resolvedLocale.locale, resolvedLocale.strippedPath),
    navItems: buildThemeNavItems(site, resolvedLocale.locale, resolvedLocale.strippedPath, t),
    modules: site.modules,
    themeSettings,
    t,
  };

  return {
    provider,
    site,
    theme,
    siteViewModel,
    resolvedLocale,
  };
}

export function applyPublicPageHeaders(headers: Headers, initialized: boolean, cacheEpoch: number) {
  if (!initialized) {
    headers.set("Cache-Control", "no-store");
    return;
  }

  const cacheHeaders = createPublicCacheHeaders({
    maxAge: 60,
    sMaxAge: 300,
    swr: 600,
    cacheEpoch,
  });

  for (const [key, value] of Object.entries(cacheHeaders)) {
    headers.set(key, value);
  }
}
