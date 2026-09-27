// Custom navigation bar entries, stored in client config under
// `header.nav_items` as a JSON array. The site header renders these when the
// admin has configured at least one entry; otherwise it falls back to the
// built-in pages (article/timeline/moments/hashtags/friends/about).

export const NAV_ITEMS_CONFIG_KEY = "header.nav_items";

export interface NavItemConfig {
  /** Display text shown in the navigation bar. */
  title: string;
  /** In-app path (`/timeline`) or absolute URL for external links. */
  href: string;
  /** Optional sort weight; the configured order is kept when omitted. */
  order?: number;
  /** Hide the entry without deleting it. */
  enabled?: boolean;
}

export function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href) || /^\/\//.test(href);
}

/**
 * Lenient parser: admin config travels as JSON over the wire and older rows may
 * store a plain string, so never throw — return null to mean "use the defaults".
 */
export function parseNavItems(raw: unknown): NavItemConfig[] | null {
  let value: unknown = raw;

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      value = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  if (!Array.isArray(value)) return null;

  const items = value
    .map((entry): NavItemConfig | null => {
      if (!entry || typeof entry !== "object") return null;
      const record = entry as Record<string, unknown>;
      const title = typeof record.title === "string" ? record.title.trim() : "";
      const href = typeof record.href === "string" ? record.href.trim() : "";
      if (!title || !href) return null;
      const order = typeof record.order === "number" && Number.isFinite(record.order) ? record.order : undefined;
      const enabled = record.enabled === false ? false : true;
      return { title, href, order, enabled };
    })
    .filter((item): item is NavItemConfig => item !== null);

  return items.length > 0 ? items : null;
}

/** Enabled entries only, ordered by `order` while preserving insertion order. */
export function resolveNavItems(raw: unknown): NavItemConfig[] {
  const items = parseNavItems(raw) ?? [];
  return items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.enabled !== false)
    .sort((a, b) => {
      const orderA = a.item.order ?? a.index;
      const orderB = b.item.order ?? b.index;
      return orderA - orderB;
    })
    .map(({ item }) => item);
}

export function serializeNavItems(items: NavItemConfig[]): string {
  return JSON.stringify(items);
}
