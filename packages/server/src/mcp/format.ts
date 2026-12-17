import { normalizeLocaleTag } from "@openrin/i18n/routing";

export function resolveMcpPagination(
  args: Record<string, unknown>,
  opts: { defaultLimit?: number; maxLimit: number },
): { limit: number; offset: number } {
  const defaultLimit = opts.defaultLimit ?? 20;
  const rawLimit =
    typeof args.limit === "number" && Number.isFinite(args.limit)
      ? Math.trunc(args.limit)
      : defaultLimit;
  const rawOffset =
    typeof args.offset === "number" && Number.isFinite(args.offset) ? Math.trunc(args.offset) : 0;

  return {
    limit: Math.min(opts.maxLimit, Math.max(1, rawLimit)),
    offset: Math.max(0, rawOffset),
  };
}

export function toPaginatedPayload<T>(
  items: T[],
  total: number,
  limit: number,
  offset: number,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  const normalizedTotal = Math.max(0, total);
  const hasMore = offset + items.length < normalizedTotal;
  return {
    ...(extra ?? {}),
    items,
    total: normalizedTotal,
    limit,
    offset,
    hasMore,
    nextOffset: hasMore ? offset + items.length : null,
  };
}

export function projectEntryDetail(
  raw: unknown,
  opts: { locale?: string; includeRenderedHtml?: boolean; includeToc?: boolean },
): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }
  const entry = raw as Record<string, unknown>;
  if (!Array.isArray(entry.translations)) {
    return raw;
  }

  const rawTranslations = entry.translations as Array<Record<string, unknown>>;
  const availableLocales = rawTranslations
    .map((tr) => (typeof tr?.locale === "string" ? tr.locale : ""))
    .filter(Boolean);

  const requestedLocaleRaw = opts.locale?.trim();
  const normalizedTarget = requestedLocaleRaw ? normalizeLocaleTag(requestedLocaleRaw) : null;

  const filtered = requestedLocaleRaw
    ? rawTranslations.filter((tr) => {
        const trLocale = typeof tr?.locale === "string" ? tr.locale : "";
        if (!trLocale) return false;
        if (normalizedTarget && normalizeLocaleTag(trLocale) === normalizedTarget) {
          return true;
        }
        return trLocale.toLowerCase() === requestedLocaleRaw.toLowerCase();
      })
    : rawTranslations;

  const translations = filtered.map((tr) => {
    const { renderedHtml, toc, ...rest } = tr;
    return {
      ...rest,
      ...(opts.includeRenderedHtml === true ? { renderedHtml } : {}),
      ...(opts.includeToc === true ? { toc } : {}),
    };
  });

  return {
    ...entry,
    availableLocales,
    translations,
  };
}

export function projectMomentItem(
  raw: Record<string, unknown>,
  opts: { includeRenderedHtml?: boolean; includeTranslations?: boolean },
): Record<string, unknown> {
  const { renderedHtml, translations, ...rest } = raw;
  const translationsObj =
    translations && typeof translations === "object" && !Array.isArray(translations)
      ? (translations as Record<string, Record<string, unknown>>)
      : {};
  const availableLocales = Object.keys(translationsObj);

  const projected: Record<string, unknown> = {
    ...rest,
    ...(opts.includeRenderedHtml === true ? { renderedHtml } : {}),
  };

  if (opts.includeTranslations === true) {
    const cleanTranslations: Record<string, Record<string, unknown>> = {};
    for (const [locale, value] of Object.entries(translationsObj)) {
      if (!value || typeof value !== "object") continue;
      const { renderedHtml: trHtml, ...trRest } = value;
      cleanTranslations[locale] = {
        ...trRest,
        ...(opts.includeRenderedHtml === true ? { renderedHtml: trHtml } : {}),
      };
    }
    projected.translations = cleanTranslations;
  } else if (availableLocales.length > 0) {
    projected.availableLocales = availableLocales;
  }

  return projected;
}

export function projectMediaItem(
  raw: Record<string, unknown>,
  opts: { includeReferences?: boolean; includeVariants?: boolean },
): Record<string, unknown> {
  const { references, variants, ...rest } = raw;
  const variantCount = Array.isArray(variants) ? variants.length : 0;

  return {
    ...rest,
    ...(opts.includeReferences === true ? { references } : {}),
    ...(opts.includeVariants === true ? { variants } : { variantCount }),
  };
}
