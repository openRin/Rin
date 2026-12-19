import {
  appendSiteBatch,
  parseSiteBatch,
  resolveVariantUrlOrOriginal,
  SITE_BATCH_STMT_COUNT,
} from "@openrin/blog-core";
import type { FriendDTO, FriendStatus } from "@openrin/blog-core/contracts";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import type { MediaVariantsLookup, PublicSiteConfig } from "@openrin/contracts/lite";
import {
  DEFAULT_PUBLIC_SITE_CONFIG,
  type FastD1Client,
  getReadSession,
  isMissingTableError,
} from "@openrin/core";
import {
  FRIENDS_LEGACY_ORDER_BY,
  FRIENDS_ORDER_BY,
  isMissingRankKeyError,
} from "./friends-reorder.ts";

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
  rank_key?: string;
  created_at: string;
}

export type VariantsFetcher = (
  db: FastD1Client,
  urls: Iterable<string | null | undefined>,
) => Promise<MediaVariantsLookup>;

export async function fetchFriendsPageFast(
  d1: D1Database,
  preloadedSite?: PublicSiteConfig,
  fetchVariants?: VariantsFetcher | null,
  options?: { includeSite?: boolean; includeNotice?: boolean },
): Promise<{ site: PublicSiteConfig; friends: FriendDTO[]; noticeHtml: string }> {
  const includeSite = options?.includeSite ?? true;
  const includeNotice = options?.includeNotice ?? true;
  const needSiteBatch = includeSite && !preloadedSite;
  const session = getReadSession(d1);
  const buildBatch = (withRankKey: boolean): D1PreparedStatement[] => {
    const stmts: D1PreparedStatement[] = [];
    if (needSiteBatch) appendSiteBatch(session, stmts);
    stmts.push(
      session.prepare(
        withRankKey
          ? `SELECT id, name, description, avatar_url, site_url, rss_url, status, health_status, last_checked_at, sort_order, rank_key, created_at FROM friends WHERE status = 'approved' ORDER BY ${FRIENDS_ORDER_BY}`
          : `SELECT id, name, description, avatar_url, site_url, rss_url, status, health_status, last_checked_at, sort_order, created_at FROM friends WHERE status = 'approved' ORDER BY ${FRIENDS_LEGACY_ORDER_BY}`,
      ),
    );
    if (includeNotice) {
      stmts.push(
        session
          .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
          .bind(BLOG_SETTING_KEYS.FRIENDS_NOTICE),
      );
    }
    return stmts;
  };
  try {
    let results: D1Result<unknown>[];
    try {
      results = await session.batch(buildBatch(true));
    } catch (err) {
      if (!isMissingRankKeyError(err)) throw err;
      results = await session.batch(buildBatch(false));
    }
    const offset = needSiteBatch ? SITE_BATCH_STMT_COUNT : 0;
    const rawSite =
      preloadedSite ?? (needSiteBatch ? parseSiteBatch(results) : DEFAULT_PUBLIC_SITE_CONFIG);
    const friendRows = (results[offset]?.results ?? []) as RawFriendRow[];
    const rawNotice = includeNotice
      ? (results[offset + 1]?.results?.[0] as { value_json?: string } | undefined)?.value_json
      : undefined;
    let noticeHtml = "";
    if (rawNotice) {
      try {
        const parsed = JSON.parse(rawNotice) as { noticeHtml?: unknown };
        if (typeof parsed.noticeHtml === "string") noticeHtml = parsed.noticeHtml;
      } catch {
        noticeHtml = "";
      }
    }
    let variantsByUrl: MediaVariantsLookup = new Map();
    if (fetchVariants) {
      const urls: Array<string | null | undefined> = needSiteBatch
        ? [rawSite.siteAvatar, rawSite.siteFavicon]
        : [];
      for (const r of friendRows) urls.push(r.avatar_url);
      variantsByUrl = await fetchVariants(session, urls);
    }
    const site =
      preloadedSite ??
      (needSiteBatch ? parseSiteBatch(results, variantsByUrl) : DEFAULT_PUBLIC_SITE_CONFIG);
    return {
      site,
      noticeHtml,
      friends: friendRows.map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description ?? "",
        avatarUrl: resolveVariantUrlOrOriginal(r.avatar_url, "xs", variantsByUrl) ?? r.avatar_url,
        siteUrl: r.site_url,
        rssUrl: r.rss_url ?? null,
        status: r.status as FriendStatus,
        healthStatus: r.health_status,
        lastCheckedAt: r.last_checked_at ?? null,
        sortOrder: Number(r.sort_order ?? 0),
        ...(typeof r.rank_key === "string" ? { rankKey: r.rank_key } : {}),
        createdAt: r.created_at,
      })),
    };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    return { site: preloadedSite ?? DEFAULT_PUBLIC_SITE_CONFIG, friends: [], noticeHtml: "" };
  }
}
