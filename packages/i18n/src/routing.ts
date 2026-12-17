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
    strippedPath: normalizedPath,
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

export function matchLocaleTag(raw: string | null | undefined): SupportedLocale | null {
  if (!raw) {
    return null;
  }
  const direct = normalizeLocaleTag(raw);
  if (direct) {
    return direct;
  }

  const normalized = raw.trim().toLowerCase().replace(/_/g, "-");
  if (!normalized || normalized === "*") {
    return null;
  }

  if (
    normalized === "zh-tw" ||
    normalized === "zh-hk" ||
    normalized === "zh-mo" ||
    normalized.includes("hant")
  ) {
    return "zh-TW";
  }
  if (normalized === "zh" || normalized.startsWith("zh-")) {
    return "zh-CN";
  }
  if (normalized === "ja" || normalized.startsWith("ja-")) {
    return "ja";
  }
  if (normalized === "en" || normalized.startsWith("en-")) {
    return "en";
  }

  return null;
}

export function resolveRequestLocale(
  acceptLanguage?: string | null,
  explicitLocale?: string | null,
  fallback: SupportedLocale = "en",
): SupportedLocale {
  const explicitMatch = matchLocaleTag(explicitLocale);
  if (explicitMatch) {
    return explicitMatch;
  }

  if (acceptLanguage) {
    const candidates = acceptLanguage
      .split(",")
      .map((part, index) => {
        const [rawTag, ...params] = part.trim().split(";");
        let q = 1;
        for (const param of params) {
          const trimmed = param.trim().toLowerCase();
          if (trimmed.startsWith("q=")) {
            const parsed = Number.parseFloat(trimmed.slice(2));
            if (Number.isFinite(parsed)) {
              q = parsed;
            }
          }
        }
        return { tag: rawTag?.trim() ?? "", q, index };
      })
      .filter((item) => item.tag && item.q > 0)
      .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index));

    for (const candidate of candidates) {
      const matched = matchLocaleTag(candidate.tag);
      if (matched) {
        return matched;
      }
    }
  }

  return fallback;
}
