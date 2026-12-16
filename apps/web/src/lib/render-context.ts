import type { PublicSiteConfig } from "@openrin/contracts/lite";
import { parseLockedModuleIds } from "@openrin/core";
import { loadTranslator } from "@openrin/i18n/async";
import { normalizeLocaleTag, resolveLocaleFromPath } from "@openrin/i18n/routing";
import {
  buildThemeLocaleLinks,
  buildThemeNavItems,
  resolveThemeSettings,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import { COMMUNITY_MODULES, FORCED_MODULE_IDS, loadActiveTheme } from "../../rin.config.ts";

export interface WorkerRenderEnv {
  DB: D1Database;
  RIN_DISABLE_EMBEDDED_ADMIN?: string;
  RIN_FORCE_PLUGINS?: string;
}

export function extractCandidatePath(pathname: string): string {
  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const segments = normalizedPath.split("/").filter(Boolean);
  const firstSegment = segments[0];
  if (firstSegment && normalizeLocaleTag(firstSegment)) {
    const rest = segments.slice(1).join("/");
    return rest ? `/${rest}` : "/";
  }
  return normalizedPath;
}

export async function buildRenderContextFromSite(
  pathname: string,
  site: PublicSiteConfig,
  workerEnv: Pick<WorkerRenderEnv, "RIN_DISABLE_EMBEDDED_ADMIN" | "RIN_FORCE_PLUGINS">,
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

  const resolvedModules = { ...site.modules };
  for (const mod of COMMUNITY_MODULES) {
    if (resolvedModules[mod.manifest.id] === undefined) {
      resolvedModules[mod.manifest.id] = mod.manifest.defaultEnabled;
    }
  }
  const lockedIds = parseLockedModuleIds(
    workerEnv.RIN_FORCE_PLUGINS,
    COMMUNITY_MODULES.map((mod) => mod.manifest),
  );
  for (const id of FORCED_MODULE_IDS) {
    lockedIds.add(id);
  }
  for (const id of lockedIds) {
    resolvedModules[id] = true;
  }
  const effectiveSite: PublicSiteConfig = { ...site, modules: resolvedModules };
  const extraNavItems = COMMUNITY_MODULES.filter(
    (mod) => resolvedModules[mod.manifest.id] && mod.navItem,
  ).map((mod) => mod.navItem!);

  const siteViewModel: ThemeSiteViewModel = {
    siteName: effectiveSite.siteName,
    siteDescription: effectiveSite.siteDescription,
    siteAvatar: effectiveSite.siteAvatar,
    siteFavicon: effectiveSite.siteFavicon ?? "",
    footerHtml: effectiveSite.footerHtml ?? "",
    initialized: effectiveSite.initialized,
    embeddedAdminEnabled,
    locale: resolvedLocale.locale,
    defaultLocale: effectiveSite.i18n.defaultLocale,
    enabledLocales: effectiveSite.i18n.enabledLocales,
    localeLinks: buildThemeLocaleLinks(
      effectiveSite,
      resolvedLocale.locale,
      resolvedLocale.strippedPath,
    ),
    navItems: buildThemeNavItems(
      effectiveSite,
      resolvedLocale.locale,
      resolvedLocale.strippedPath,
      t,
      extraNavItems,
    ),
    modules: resolvedModules,
    themeSettings,
    t,
  };

  return {
    site: effectiveSite,
    theme,
    siteViewModel,
    resolvedLocale,
  };
}

export function applyPublicPageHeaders(
  headers: Headers,
  initialized: boolean,
  cacheEpoch: number,
  bypassBrowserCache = false,
) {
  if (!initialized) {
    headers.set("Cache-Control", "no-store");
    return;
  }

  headers.set(
    "Cache-Control",
    bypassBrowserCache
      ? "private, no-cache, must-revalidate"
      : "public, max-age=60, stale-while-revalidate=600",
  );
  headers.set("ETag", `W/"rin-e${cacheEpoch}"`);
  headers.set("X-Rin-Cache-Epoch", String(cacheEpoch));
}
