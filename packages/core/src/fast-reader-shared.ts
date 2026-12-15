import type {
  FriendDTO,
  FriendStatus,
  MomentDTO,
  MomentTranslationsMap,
  NavPageItem,
  PublicSiteConfig,
  SupportedLocale,
} from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG, parseSiteSettingsRows } from "./settings.ts";

export { SETTING_KEYS } from "./settings.ts";

export const SITE_SQL = "SELECT key, value_json FROM site_settings WHERE is_public = 1";
export const NAV_PAGES_SQL =
  "SELECT e.id, e.slug, t.locale, t.title FROM entries e INNER JOIN entry_translations t ON t.entry_id = e.id WHERE e.type = 'page' AND e.status = 'published' AND e.listed = 1 ORDER BY e.pinned DESC, e.id ASC, t.sort_order ASC, t.id ASC";

export type FastD1Client = D1Database | D1DatabaseSession;

export function getReadSession(d1: D1Database): FastD1Client {
  return typeof d1.withSession === "function" ? d1.withSession("first-unconstrained") : d1;
}

export function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function estimateReadingMinutes(plainText: string): number {
  const clean = plainText.trim();
  if (!clean) return 1;
  const cjkCount = (clean.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? [])
    .length;
  const wordCount = clean
    .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, " ")
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.ceil(cjkCount / 300 + wordCount / 220));
}

export interface RawNavPageRow {
  id: number;
  slug: string;
  locale: string;
  title: string;
}

export function buildNavPages(rows: ReadonlyArray<RawNavPageRow>): NavPageItem[] {
  const byId = new Map<number, NavPageItem>();
  for (const row of rows) {
    let item = byId.get(row.id);
    if (!item) {
      item = { slug: row.slug, titles: {}, defaultTitle: row.title };
      byId.set(row.id, item);
    }
    item.titles[row.locale] = row.title;
  }
  return [...byId.values()];
}

export function appendSiteBatch(session: FastD1Client, stmts: D1PreparedStatement[]): void {
  stmts.push(session.prepare(SITE_SQL), session.prepare(NAV_PAGES_SQL));
}

export function parseSiteBatch(results: ReadonlyArray<D1Result<unknown>>): PublicSiteConfig {
  const site = parseSiteResult(
    (results[0]?.results ?? []) as Array<{ key: string; value_json: string }>,
  );
  const navPages = buildNavPages((results[1]?.results ?? []) as RawNavPageRow[]);
  return { ...site, navPages };
}

export function parseSiteResult(
  rows: ReadonlyArray<{ key: string; value_json: string }>,
): PublicSiteConfig {
  if (rows.length === 0) return DEFAULT_PUBLIC_SITE_CONFIG;
  return parseSiteSettingsRows(rows.map((r) => ({ key: r.key, valueJson: r.value_json })));
}

export async function fetchSiteContextFast(d1: D1Database): Promise<PublicSiteConfig> {
  try {
    const session = getReadSession(d1);
    const results = await session.batch([
      session.prepare(SITE_SQL),
      session.prepare(NAV_PAGES_SQL),
    ]);
    return parseSiteBatch(results);
  } catch {
    return DEFAULT_PUBLIC_SITE_CONFIG;
  }
}

interface RawFriendRow {
  id: number;
  name: string;
  description: string;
  avatar_url: string;
  site_url: string;
  rss_url: string | null;
  status: string;
  health_status: string;
  last_checked_at: string | null;
  sort_order: number;
  created_at: string;
}

export async function fetchFriendsPageFast(
  d1: D1Database,
  preloadedSite?: PublicSiteConfig,
): Promise<{ site: PublicSiteConfig; friends: FriendDTO[] }> {
  const session = getReadSession(d1);
  const stmts: D1PreparedStatement[] = [];
  if (!preloadedSite) appendSiteBatch(session, stmts);
  stmts.push(
    session.prepare(
      "SELECT id, name, description, avatar_url, site_url, rss_url, status, health_status, last_checked_at, sort_order, created_at FROM friends WHERE status = 'approved' ORDER BY sort_order ASC, id DESC",
    ),
  );
  try {
    const results = await session.batch(stmts);
    const offset = preloadedSite ? 0 : 2;
    const site = preloadedSite ?? parseSiteBatch(results);
    const friendRows = (results[offset]?.results ?? []) as RawFriendRow[];
    return {
      site,
      friends: friendRows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description ?? "",
        avatarUrl: r.avatar_url,
        siteUrl: r.site_url,
        rssUrl: r.rss_url ?? null,
        status: r.status as FriendStatus,
        healthStatus: r.health_status,
        lastCheckedAt: r.last_checked_at ?? null,
        sortOrder: Number(r.sort_order ?? 0),
        createdAt: r.created_at,
      })),
    };
  } catch {
    return { site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG, friends: [] };
  }
}

interface RawMomentRow {
  id: number;
  author_id: number;
  content_md: string;
  rendered_html: string;
  media_json: string;
  translations_json: string | null;
  created_at: string;
  updated_at: string;
  display_name: string;
  avatar_url: string | null;
}

export async function fetchMomentsPageFast(
  d1: D1Database,
  options?: { limit?: number; offset?: number; preloadedSite?: PublicSiteConfig },
): Promise<{
  site: PublicSiteConfig;
  localizeMoments: (locale?: SupportedLocale) => { items: MomentDTO[]; total: number };
}> {
  const limit = options?.limit ?? 50;
  const offset = options?.offset ?? 0;
  const preloadedSite = options?.preloadedSite;
  const session = getReadSession(d1);
  const stmts: D1PreparedStatement[] = [];
  if (!preloadedSite) appendSiteBatch(session, stmts);
  stmts.push(
    session
      .prepare(
        "SELECT m.id, m.author_id, m.content_md, m.rendered_html, m.media_json, m.translations_json, m.created_at, m.updated_at, u.display_name, u.avatar_url FROM moments m INNER JOIN users u ON m.author_id = u.id ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?",
      )
      .bind(limit, offset),
    session.prepare("SELECT COUNT(*) AS total FROM moments"),
  );
  try {
    const results = await session.batch(stmts);
    const idx = preloadedSite ? 0 : 2;
    const site = preloadedSite ?? parseSiteBatch(results);
    const momentRows = (results[idx]?.results ?? []) as RawMomentRow[];
    const countRow = (results[idx + 1]?.results?.[0] ?? null) as { total?: number } | null;
    const total = Number(countRow?.total ?? momentRows.length);
    return {
      site,
      localizeMoments(locale?: SupportedLocale) {
        const items: MomentDTO[] = momentRows.map((r) => {
          const translations = safeJson<MomentTranslationsMap>(r.translations_json, {});
          const localized = locale ? translations[locale] : undefined;
          return {
            id: r.id,
            authorId: r.author_id,
            authorName: r.display_name,
            authorAvatar: r.avatar_url ?? null,
            contentMd: localized?.contentMd ? localized.contentMd : r.content_md,
            renderedHtml: localized?.contentMd ? localized.renderedHtml : r.rendered_html,
            media: safeJson<string[]>(r.media_json, []),
            translations,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          };
        });
        return { items, total };
      },
    };
  } catch {
    return {
      site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG,
      localizeMoments: () => ({ items: [], total: 0 }),
    };
  }
}
