import {
  LOCALE_URL_SEGMENTS,
  SUPPORTED_LOCALES,
  type SupportedLocale,
} from "@openrin/contracts/lite";

const SEGMENT_TO_LOCALE = new Map<string, SupportedLocale>();
for (const locale of SUPPORTED_LOCALES) {
  SEGMENT_TO_LOCALE.set(locale.toLowerCase(), locale);
  SEGMENT_TO_LOCALE.set(LOCALE_URL_SEGMENTS[locale].toLowerCase(), locale);
}

export interface ResolvedLocalePath {
  locale: SupportedLocale;
  strippedPath: string;
  hasPrefix: boolean;
  isDefault: boolean;
}

export function normalizeLocaleTag(input: string | null | undefined): SupportedLocale | null {
  if (!input) {
    return null;
  }
  return SEGMENT_TO_LOCALE.get(input.trim().toLowerCase()) ?? null;
}

export function toLocaleUrlSegment(locale: SupportedLocale): string {
  return LOCALE_URL_SEGMENTS[locale];
}

export function resolveLocaleFromPath(
  pathname: string,
  enabledLocales: readonly SupportedLocale[],
  defaultLocale: SupportedLocale,
): ResolvedLocalePath {
  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const segments = normalizedPath.split("/").filter(Boolean);
  const firstSegment = segments[0];

  if (firstSegment) {
    const matched = normalizeLocaleTag(firstSegment);
    if (matched && enabledLocales.includes(matched)) {
      const rest = segments.slice(1).join("/");
      return {
        locale: matched,
        strippedPath: rest ? `/${rest}` : "/",
        hasPrefix: true,
        isDefault: matched === defaultLocale,
      };
    }
  }

  return {
    locale: defaultLocale,
    strippedPath: normalizedPath === "" ? "/" : normalizedPath,
    hasPrefix: false,
    isDefault: true,
  };
}

export function buildLocalizedPath(
  path: string,
  locale: SupportedLocale,
  defaultLocale: SupportedLocale,
): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  if (locale === defaultLocale) {
    return cleanPath;
  }

  const prefix = `/${toLocaleUrlSegment(locale)}`;
  return cleanPath === "/" ? `${prefix}/` : `${prefix}${cleanPath}`;
}
