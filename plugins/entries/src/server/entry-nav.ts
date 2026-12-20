import {
  buildEntryPath,
  type EntryPermalinkInput,
  POST_PERMALINK_FORMATS,
} from "@openrin/blog-core/contracts";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { ThemeNavItem, ThemeSiteViewModel } from "@openrin/theme-sdk";

function normalizeCandidatePath(rawHref: string): string {
  const pathOnly = rawHref.split(/[?#]/, 1)[0] ?? "";
  let decoded = pathOnly;
  try {
    decoded = decodeURIComponent(pathOnly);
  } catch {
    decoded = pathOnly;
  }
  if (decoded.length > 1 && decoded.endsWith("/")) {
    return decoded.slice(0, -1);
  }
  return decoded || "/";
}

/**
 * Marks nav items pointing to any permalink alias of the current entry as active
 * so custom links like `/post/about` stay highlighted when `postPermalinkFormat`
 * routes the post to e.g. `/:year/:month/:slug`.
 */
export function resolveEntryNavSite(
  entry: EntryPermalinkInput,
  site: ThemeSiteViewModel,
): ThemeSiteViewModel {
  if (!site.navItems.length) return site;

  const candidatePaths = new Set<string>();
  const formats = entry.type === "page" ? ([undefined] as const) : POST_PERMALINK_FORMATS;
  for (const fmt of formats) {
    const basePath = buildEntryPath(entry, fmt);
    const localized = buildLocalizedPath(basePath, site.locale, site.defaultLocale);
    candidatePaths.add(normalizeCandidatePath(localized));
  }

  let changed = false;
  const navItems: ThemeNavItem[] = site.navItems.map((item) => {
    if (item.active || item.external || !item.href.startsWith("/")) return item;
    const normalized = normalizeCandidatePath(item.href);
    if (!candidatePaths.has(normalized)) return item;
    changed = true;
    return {
      ...item,
      active: true,
      ...(item.activeIconSvg ? { iconSvg: item.activeIconSvg } : {}),
      ...(item.activeIconUrl ? { iconUrl: item.activeIconUrl } : {}),
    };
  });

  return changed ? { ...site, navItems } : site;
}
