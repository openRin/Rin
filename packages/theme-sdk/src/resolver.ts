import {
  LOCALE_LABELS,
  type PublicSiteConfig,
  type SupportedLocale,
  type ThemeMetadata,
  type ThemeSettingsSchema,
  type ThemeSettingValues,
} from "@openrin/contracts/lite";
import type { TranslateFn } from "@openrin/i18n/async";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import type { RinTheme, ThemeLocaleLink, ThemeNavItem } from "./types.ts";

export function resolveActiveTheme<TTheme extends ThemeMetadata>(
  themes: readonly TTheme[],
  activeThemeId: string,
): TTheme {
  if (themes.length === 0) {
    throw new Error("At least one RinTheme must be registered.");
  }
  const found = themes.find((theme) => theme.id === activeThemeId);
  return found ?? themes[0]!;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export function resolveThemeSettings(
  schema: ThemeSettingsSchema,
  rawOverrides?: ThemeSettingValues | null,
): ThemeSettingValues {
  const resolved: ThemeSettingValues = {};
  for (const field of schema) {
    const candidate = rawOverrides?.[field.key];
    if (candidate === undefined) {
      resolved[field.key] = field.defaultValue;
      continue;
    }

    switch (field.type) {
      case "boolean":
        resolved[field.key] = typeof candidate === "boolean" ? candidate : field.defaultValue;
        break;
      case "number":
        resolved[field.key] =
          typeof candidate === "number" && Number.isFinite(candidate)
            ? candidate
            : field.defaultValue;
        break;
      case "color":
        resolved[field.key] =
          typeof candidate === "string" && HEX_COLOR_RE.test(candidate.trim())
            ? candidate.trim()
            : field.defaultValue;
        break;
      case "select":
        resolved[field.key] =
          typeof candidate === "string" && field.options.some((opt) => opt.value === candidate)
            ? candidate
            : field.defaultValue;
        break;
      default:
        resolved[field.key] = typeof candidate === "string" ? candidate : field.defaultValue;
        break;
    }
  }
  return resolved;
}

export function toThemeMetadata(theme: RinTheme): ThemeMetadata {
  return {
    id: theme.id,
    name: theme.name,
    version: theme.version,
    description: theme.description,
    author: theme.author,
    settingsSchema: theme.settingsSchema,
  };
}

export function buildThemeNavItems(
  site: PublicSiteConfig,
  locale: SupportedLocale,
  strippedPath: string,
  t: TranslateFn,
  extraNavItems: readonly { label: string; path: string }[] = [],
): ThemeNavItem[] {
  const defaultLocale = site.i18n.defaultLocale;
  const items: ThemeNavItem[] = [
    {
      label: t("nav.home"),
      href: buildLocalizedPath("/", locale, defaultLocale),
      active: strippedPath === "/",
    },
    {
      label: t("nav.archive"),
      href: buildLocalizedPath("/archive", locale, defaultLocale),
      active: strippedPath.startsWith("/archive"),
    },
    {
      label: t("nav.tags"),
      href: buildLocalizedPath("/tags", locale, defaultLocale),
      active: strippedPath.startsWith("/tags"),
    },
  ];

  if (site.modules.moments) {
    items.push({
      label: t("nav.moments"),
      href: buildLocalizedPath("/moments", locale, defaultLocale),
      active: strippedPath.startsWith("/moments"),
    });
  }

  if (site.modules.friends) {
    items.push({
      label: t("nav.friends"),
      href: buildLocalizedPath("/friends", locale, defaultLocale),
      active: strippedPath.startsWith("/friends"),
    });
  }

  for (const page of site.navPages ?? []) {
    const cleanPath = `/${page.slug.replace(/^\/+/, "")}`;
    const href = buildLocalizedPath(cleanPath, locale, defaultLocale);
    if (items.some((item) => item.href === href)) continue;
    const label =
      page.titles[locale] || page.titles[defaultLocale] || page.defaultTitle || page.slug;
    items.push({
      label,
      href,
      active: strippedPath === cleanPath || strippedPath.startsWith(`${cleanPath}/`),
    });
  }

  if (site.modules.search) {
    items.push({
      label: t("nav.search"),
      href: buildLocalizedPath("/search", locale, defaultLocale),
      active: strippedPath.startsWith("/search"),
    });
  }

  for (const extra of extraNavItems) {
    const cleanPath = extra.path.startsWith("/") ? extra.path : `/${extra.path}`;
    items.push({
      label: extra.label,
      href: buildLocalizedPath(cleanPath, locale, defaultLocale),
      active: strippedPath === cleanPath || strippedPath.startsWith(`${cleanPath}/`),
    });
  }

  return items;
}

export function buildThemeLocaleLinks(
  site: PublicSiteConfig,
  activeLocale: SupportedLocale,
  strippedPath: string,
): ThemeLocaleLink[] {
  return site.i18n.enabledLocales.map((locale) => ({
    locale,
    label: LOCALE_LABELS[locale],
    href: buildLocalizedPath(strippedPath, locale, site.i18n.defaultLocale),
    active: locale === activeLocale,
  }));
}
