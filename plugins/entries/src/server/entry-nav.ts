import {
  buildEntryPath,
  type EntryPermalinkInput,
  POST_PERMALINK_FORMATS,
} from "@openrin/blog-core/contracts";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { ThemeNavItem, ThemeSiteViewModel } from "@openrin/theme-sdk";

type NavItemWithChildren = ThemeNavItem & {
  readonly children?: readonly NavItemWithChildren[];
};

const MAX_NAV_DEPTH = 8;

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

function markNavItems(
  items: readonly NavItemWithChildren[],
  candidatePaths: ReadonlySet<string>,
  depth = 0,
): { items: NavItemWithChildren[]; changed: boolean } {
  let changed = false;
  const next = items.map((item) => {
    let nextChildren = item.children;
    let childrenChanged = false;
    if (depth < MAX_NAV_DEPTH && Array.isArray(item.children) && item.children.length > 0) {
      const childResult = markNavItems(item.children, candidatePaths, depth + 1);
      if (childResult.changed) {
        nextChildren = childResult.items;
        childrenChanged = true;
      }
    }

    const canMatchSelf =
      !item.active &&
      !item.external &&
      typeof item.href === "string" &&
      item.href.startsWith("/") &&
      candidatePaths.has(normalizeCandidatePath(item.href));

    if (!canMatchSelf && !childrenChanged) return item;
    changed = true;
    return {
      ...item,
      ...(canMatchSelf
        ? {
            active: true,
            ...(item.activeIconSvg ? { iconSvg: item.activeIconSvg } : {}),
            ...(item.activeIconUrl ? { iconUrl: item.activeIconUrl } : {}),
          }
        : {}),
      ...(childrenChanged ? { children: nextChildren } : {}),
    };
  });

  return { items: next, changed };
}

/**
 * Marks nav items (including nested `children`) pointing to any permalink alias
 * of the current entry as active so custom links like `/post/about` stay
 * highlighted when `postPermalinkFormat` routes the post to e.g. `/:year/:month/:slug`.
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

  const result = markNavItems(site.navItems as readonly NavItemWithChildren[], candidatePaths);
  return result.changed ? { ...site, navItems: result.items } : site;
}
