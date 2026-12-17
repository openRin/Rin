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
import { FORCED_MODULE_IDS, loadActiveTheme } from "../../rin.config.ts";
import { BUNDLED_SSR_PLUGINS } from "../generated/ssr-plugins.ts";
import { getSsrPluginHost, type SsrPluginHost } from "./ssr-kernel.ts";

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

export async function resolveEffectiveSite(
  site: PublicSiteConfig,
  workerEnv: Pick<WorkerRenderEnv, "RIN_FORCE_PLUGINS">,
  ssrHost: SsrPluginHost = getSsrPluginHost(),
): Promise<PublicSiteConfig> {
  const resolvedModules = { ...site.modules };
  for (const mod of BUNDLED_SSR_PLUGINS) {
    if (resolvedModules[mod.id] === undefined) {
      resolvedModules[mod.id] = mod.defaultEnabled ?? true;
    }
  }
  const lockedIds = parseLockedModuleIds(workerEnv.RIN_FORCE_PLUGINS);
  for (const id of FORCED_MODULE_IDS) {
    lockedIds.add(id);
  }
  for (const id of lockedIds) {
    resolvedModules[id] = true;
  }
  await ssrHost.reconcile(resolvedModules, site.cacheEpoch);
  return { ...site, modules: resolvedModules };
}

export async function buildRenderContextFromSite(
  pathname: string,
  site: PublicSiteConfig,
  workerEnv: Pick<WorkerRenderEnv, "RIN_DISABLE_EMBEDDED_ADMIN" | "RIN_FORCE_PLUGINS">,
  ssrHost: SsrPluginHost = getSsrPluginHost(),
  alreadyResolved = false,
) {
  const resolvedLocale = resolveLocaleFromPath(
    pathname,
    site.i18n.enabledLocales,
    site.i18n.defaultLocale,
  );
  const [theme, t, effectiveSite] = await Promise.all([
    loadActiveTheme(site.activeThemeId),
    loadTranslator(resolvedLocale.locale),
    alreadyResolved ? Promise.resolve(site) : resolveEffectiveSite(site, workerEnv, ssrHost),
  ]);
  const themeSettings = resolveThemeSettings(theme.settingsSchema, effectiveSite.themeSettings);
  const embeddedAdminEnabled = workerEnv.RIN_DISABLE_EMBEDDED_ADMIN !== "true";

  const baseViewModel: ThemeSiteViewModel = {
    siteName: effectiveSite.siteName,
    siteDescription: effectiveSite.siteDescription,
    siteAvatar: effectiveSite.siteAvatar,
    siteFavicon: effectiveSite.siteFavicon ?? "",
    footerHtml: effectiveSite.footerHtml ?? "",
    turnstileSiteKey: effectiveSite.turnstileSiteKey ?? "",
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
    navItems: [],
    modules: effectiveSite.modules,
    themeSettings,
    t,
  };

  const pluginNavItems = ssrHost.getNavItems(baseViewModel);
  const siteViewModel: ThemeSiteViewModel = {
    ...baseViewModel,
    navItems: buildThemeNavItems(
      effectiveSite,
      resolvedLocale.locale,
      resolvedLocale.strippedPath,
      t,
      pluginNavItems,
    ),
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
