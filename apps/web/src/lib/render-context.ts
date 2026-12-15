import type { PublicSiteConfig } from "@rin/contracts/lite";
import { createPublicCacheHeaders } from "@rin/core/fast-reader";
import { loadTranslator } from "@rin/i18n/async";
import { normalizeLocaleTag, resolveLocaleFromPath } from "@rin/i18n/routing";
import {
  buildThemeLocaleLinks,
  buildThemeNavItems,
  resolveThemeSettings,
  type ThemeSiteViewModel,
} from "@rin/theme-sdk";
import { loadActiveTheme } from "../../rin.config.ts";

export interface WorkerRenderEnv {
  DB: D1Database;
  RIN_DISABLE_EMBEDDED_ADMIN?: string;
}

export function extractCandidatePath(pathname: string): string {
  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const segments = normalizedPath.split("/").filter(Boolean);
  const firstSegment = segments[0];
  if (firstSegment && normalizeLocaleTag(firstSegment)) {
    const rest = segments.slice(1).join("/");
    return rest ? `/${rest}` : "/";
  }
  return normalizedPath === "" ? "/" : normalizedPath;
}

export async function buildRenderContextFromSite(
  pathname: string,
  site: PublicSiteConfig,
  workerEnv: Pick<WorkerRenderEnv, "RIN_DISABLE_EMBEDDED_ADMIN">,
) {
  const resolvedLocale = resolveLocaleFromPath(
    pathname,
    site.i18n.enabledLocales,
    site.i18n.defaultLocale,
  );
  const [theme, t] = await Promise.all([
    loadActiveTheme(site.activeThemeId),
    loadTranslator(resolvedLocale.locale),
  ]);
  const themeSettings = resolveThemeSettings(theme.settingsSchema, site.themeSettings);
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
