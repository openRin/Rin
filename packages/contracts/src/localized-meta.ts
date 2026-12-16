export interface LocalizedMetaEntry {
  name?: string;
  description?: string;
}

export type LocalizedMetaMap = Record<string, LocalizedMetaEntry>;

function pickLocalizedEntry(
  i18n: LocalizedMetaMap | undefined,
  locale: string,
): LocalizedMetaEntry | undefined {
  if (!i18n) return undefined;
  const trimmed = locale.trim();
  if (!trimmed) return undefined;

  if (i18n[trimmed]) return i18n[trimmed];

  const lower = trimmed.toLowerCase();
  const entries = Object.entries(i18n);
  const exactInsensitive = entries.find(([key]) => key.toLowerCase() === lower);
  if (exactInsensitive) return exactInsensitive[1];

  const baseLang = lower.split("-")[0] ?? lower;
  if (i18n[baseLang]) return i18n[baseLang];

  const baseInsensitive = entries.find(([key]) => key.toLowerCase() === baseLang);
  if (baseInsensitive) return baseInsensitive[1];

  const prefixMatch = entries.find(([key]) => key.toLowerCase().startsWith(`${baseLang}-`));
  return prefixMatch?.[1];
}

export function resolveLocalizedMetadata(
  base: {
    name: string;
    description: string;
    i18n?: LocalizedMetaMap;
  },
  locale: string,
): { name: string; description: string } {
  const entry = pickLocalizedEntry(base.i18n, locale);
  const localizedName = entry?.name?.trim();
  const localizedDesc = entry?.description?.trim();
  return {
    name: localizedName || base.name,
    description: localizedDesc || base.description,
  };
}
