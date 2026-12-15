import type {
  CommentDTO,
  EntryDetailDTO,
  EntryFeatures,
  EntryStatsDTO,
  EntrySummaryDTO,
  EntryType,
  FriendDTO,
  MomentDTO,
  MomentTranslationsMap,
  PublicSiteConfig,
  SupportedLocale,
  TagDTO,
  ThemeSettingValues,
  TocItem,
} from "@rin/contracts";
import {
  comments,
  createDb,
  entries,
  entryStats,
  entryTags,
  entryTranslations,
  friends,
  moments,
  type RinDatabase,
  siteSettings,
  tags,
  users,
} from "@rin/db";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { buildNavPages } from "./fast-reader-shared.ts";
import { estimateHllCount } from "./hll.ts";
import { DEFAULT_PUBLIC_SITE_CONFIG, parseSiteSettingsRows, SETTING_KEYS } from "./settings.ts";

export interface ListEntriesQuery {
  locale: SupportedLocale;
  type?: EntryType;
  limit?: number;
  offset?: number;
  tagSlug?: string;
}

export interface ListEntriesResult {
  items: EntrySummaryDTO[];
  total: number;
}

export interface ContentDataProvider {
  getSiteContext(): Promise<PublicSiteConfig>;
  listPublishedEntries(
    query: ListEntriesQuery,
    preloadedSite?: PublicSiteConfig,
  ): Promise<ListEntriesResult>;
  getEntryBySlug(
    slug: string,
    locale: SupportedLocale,
    preloadedSite?: PublicSiteConfig,
  ): Promise<EntryDetailDTO | null>;
  listTags(): Promise<TagDTO[]>;
  listTagsWithCounts(locale: SupportedLocale, preloadedSite?: PublicSiteConfig): Promise<TagDTO[]>;
  listApprovedComments(entryId: number): Promise<CommentDTO[]>;
  listMoments(
    limit?: number,
    offset?: number,
    locale?: SupportedLocale,
  ): Promise<{ items: MomentDTO[]; total: number }>;
  listApprovedFriends(): Promise<FriendDTO[]>;
  getEntryStats(entryId: number): Promise<EntryStatsDTO>;
  getThemeSettings(themeId: string): Promise<ThemeSettingValues>;
}

function estimateReadingMinutes(plainText: string): number {
  const clean = plainText.trim();
  if (!clean) {
    return 1;
  }
  const cjkCount = (clean.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? [])
    .length;
  const wordCount = clean
    .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, " ")
    .split(/\s+/)
    .filter(Boolean).length;
  const minutes = Math.ceil(cjkCount / 300 + wordCount / 220);
  return Math.max(1, minutes);
}

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class DirectDataProvider implements ContentDataProvider {
  private readonly db: RinDatabase;

  constructor(dbOrD1: RinDatabase | D1Database) {
    this.db = "select" in dbOrD1 ? dbOrD1 : createDb(dbOrD1);
  }

  async getSiteContext(): Promise<PublicSiteConfig> {
    try {
      const [rows, navPageRows] = await Promise.all([
        this.db
          .select({ key: siteSettings.key, valueJson: siteSettings.valueJson })
          .from(siteSettings)
          .where(eq(siteSettings.isPublic, true)),
        this.db
          .select({
            id: entries.id,
            slug: entries.slug,
            locale: entryTranslations.locale,
            title: entryTranslations.title,
          })
          .from(entries)
          .innerJoin(entryTranslations, eq(entryTranslations.entryId, entries.id))
          .where(
            and(
              eq(entries.type, "page"),
              eq(entries.status, "published"),
              eq(entries.listed, true),
            ),
          )
          .orderBy(
            desc(entries.pinned),
            asc(entries.id),
            asc(entryTranslations.sortOrder),
            asc(entryTranslations.id),
          ),
      ]);
      return {
        ...parseSiteSettingsRows(rows),
        navPages: buildNavPages(navPageRows),
      };
    } catch {
      return DEFAULT_PUBLIC_SITE_CONFIG;
    }
  }

  async getThemeSettings(themeId: string): Promise<ThemeSettingValues> {
    try {
      const rows = await this.db
        .select({ valueJson: siteSettings.valueJson })
        .from(siteSettings)
        .where(eq(siteSettings.key, `${SETTING_KEYS.THEME_SETTINGS_PREFIX}${themeId}`))
        .limit(1);
      if (!rows[0]) {
        return {};
      }
      return safeJson<ThemeSettingValues>(rows[0].valueJson, {});
    } catch {
      return {};
    }
  }

  async listPublishedEntries(
    query: ListEntriesQuery,
    preloadedSite?: PublicSiteConfig,
  ): Promise<ListEntriesResult> {
    const site = preloadedSite ?? (await this.getSiteContext());
    const type = query.type ?? "post";
    const limit = query.limit ?? site.pageSize;
    const offset = query.offset ?? 0;

    let filterEntryIds: number[] | null = null;
    if (query.tagSlug) {
      try {
        const tagRows = await this.db
          .select({ id: tags.id })
          .from(tags)
          .where(eq(tags.slug, query.tagSlug))
          .limit(1);
        const tag = tagRows[0];
        if (!tag) {
          return { items: [], total: 0 };
        }
        const joins = await this.db
          .select({ entryId: entryTags.entryId })
          .from(entryTags)
          .where(eq(entryTags.tagId, tag.id));
        filterEntryIds = joins.map((j) => j.entryId);
        if (filterEntryIds.length === 0) {
          return { items: [], total: 0 };
        }
      } catch {
        return { items: [], total: 0 };
      }
    }

    let entryRows: Array<typeof entries.$inferSelect> = [];
    try {
      entryRows = await this.db
        .select()
        .from(entries)
        .where(
          and(
            eq(entries.type, type),
            eq(entries.status, "published"),
            eq(entries.listed, true),
            filterEntryIds ? inArray(entries.id, filterEntryIds) : undefined,
          ),
        )
        .orderBy(desc(entries.pinned), desc(entries.publishedAt), desc(entries.id));
    } catch {
      return { items: [], total: 0 };
    }

    if (entryRows.length === 0) {
      return { items: [], total: 0 };
    }

    const entryIds = entryRows.map((row) => row.id);
    const authorIds = [...new Set(entryRows.map((row) => row.authorId))];

    const [translationRows, authorRows, tagJoinRows] = await Promise.all([
      this.db
        .select({
          entryId: entryTranslations.entryId,
          locale: entryTranslations.locale,
          title: entryTranslations.title,
          summary: entryTranslations.summary,
          aiSummary: entryTranslations.aiSummary,
          plainText: entryTranslations.plainText,
        })
        .from(entryTranslations)
        .where(inArray(entryTranslations.entryId, entryIds))
        .orderBy(asc(entryTranslations.sortOrder), asc(entryTranslations.id)),
      this.db
        .select({
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
        })
        .from(users)
        .where(inArray(users.id, authorIds)),
      this.db
        .select({
          entryId: entryTags.entryId,
          tagId: tags.id,
          slug: tags.slug,
          name: tags.name,
        })
        .from(entryTags)
        .innerJoin(tags, eq(entryTags.tagId, tags.id))
        .where(inArray(entryTags.entryId, entryIds)),
    ]);

    const translationsByEntry = new Map<
      number,
      Array<{
        entryId: number;
        locale: string;
        title: string;
        summary: string;
        aiSummary: string | null;
        plainText: string;
      }>
    >();
    for (const tr of translationRows) {
      const list = translationsByEntry.get(tr.entryId) ?? [];
      list.push(tr);
      translationsByEntry.set(tr.entryId, list);
    }

    const authorsById = new Map(authorRows.map((a) => [a.id, a]));
    const tagsByEntry = new Map<number, TagDTO[]>();
    for (const row of tagJoinRows) {
      const list = tagsByEntry.get(row.entryId) ?? [];
      list.push({ id: row.tagId, slug: row.slug, name: row.name });
      tagsByEntry.set(row.entryId, list);
    }

    const defaultLocale = site.i18n.defaultLocale;
    const hideUntranslated = !site.i18n.showUntranslatedInList && query.locale !== defaultLocale;

    const mapped: EntrySummaryDTO[] = [];
    for (const entry of entryRows) {
      const list = translationsByEntry.get(entry.id) ?? [];
      if (list.length === 0) {
        continue;
      }

      const exact = list.find((t) => t.locale === query.locale);
      if (hideUntranslated && !exact) {
        continue;
      }

      const chosen = exact ?? list[0];
      if (!chosen) {
        continue;
      }

      const author = authorsById.get(entry.authorId) ?? {
        id: entry.authorId,
        username: "unknown",
        displayName: "Unknown",
        avatarUrl: null,
      };

      mapped.push({
        id: entry.id,
        slug: entry.slug,
        type: entry.type,
        status: entry.status,
        pinned: entry.pinned,
        listed: entry.listed,
        coverImage: entry.coverImage,
        publishedAt: entry.publishedAt,
        updatedAt: entry.updatedAt,
        author,
        tags: tagsByEntry.get(entry.id) ?? [],
        locale: chosen.locale as SupportedLocale,
        requestedLocale: query.locale,
        isFallbackLocale: chosen.locale !== query.locale,
        availableLocales: list.map((t) => t.locale as SupportedLocale),
        title: chosen.title,
        summary: chosen.summary,
        aiSummary: chosen.aiSummary,
        readingTimeMinutes: estimateReadingMinutes(chosen.plainText),
      });
    }

    return {
      items: mapped.slice(offset, offset + limit),
      total: mapped.length,
    };
  }

  async getEntryBySlug(
    slug: string,
    locale: SupportedLocale,
    preloadedSite?: PublicSiteConfig,
  ): Promise<EntryDetailDTO | null> {
    const site = preloadedSite ?? (await this.getSiteContext());
    let entryRow: typeof entries.$inferSelect | undefined;
    try {
      const rows = await this.db
        .select()
        .from(entries)
        .where(and(eq(entries.slug, slug), eq(entries.status, "published")))
        .limit(1);
      entryRow = rows[0];
    } catch {
      return null;
    }

    if (!entryRow) {
      return null;
    }

    const [translationRows, authorRows, tagRows] = await Promise.all([
      this.db
        .select()
        .from(entryTranslations)
        .where(eq(entryTranslations.entryId, entryRow.id))
        .orderBy(asc(entryTranslations.sortOrder), asc(entryTranslations.id)),
      this.db
        .select({
          id: users.id,
          username: users.username,
          displayName: users.displayName,
          avatarUrl: users.avatarUrl,
        })
        .from(users)
        .where(eq(users.id, entryRow.authorId))
        .limit(1),
      this.db
        .select({
          id: tags.id,
          slug: tags.slug,
          name: tags.name,
        })
        .from(entryTags)
        .innerJoin(tags, eq(entryTags.tagId, tags.id))
        .where(eq(entryTags.entryId, entryRow.id)),
    ]);

    if (translationRows.length === 0) {
      return null;
    }

    const chosen = translationRows.find((t) => t.locale === locale) ?? translationRows[0];

    if (!chosen) {
      return null;
    }

    const author = authorRows[0] ?? {
      id: entryRow.authorId,
      username: "unknown",
      displayName: "Unknown",
      avatarUrl: null,
    };

    const defaultFeatures: EntryFeatures = {
      hasCode: false,
      hasMath: false,
      hasMermaid: false,
      hasImages: false,
    };

    return {
      id: entryRow.id,
      slug: entryRow.slug,
      type: entryRow.type,
      status: entryRow.status,
      pinned: entryRow.pinned,
      listed: entryRow.listed,
      coverImage: entryRow.coverImage,
      publishedAt: entryRow.publishedAt,
      updatedAt: entryRow.updatedAt,
      author,
      tags: tagRows,
      locale: chosen.locale as SupportedLocale,
      requestedLocale: locale,
      isFallbackLocale: chosen.locale !== locale,
      availableLocales: translationRows.map((t) => t.locale as SupportedLocale),
      title: chosen.title,
      summary: chosen.summary,
      aiSummary: chosen.aiSummary,
      readingTimeMinutes: estimateReadingMinutes(chosen.plainText),
      contentMd: chosen.contentMd,
      renderedHtml: chosen.renderedHtml,
      toc: safeJson<TocItem[]>(chosen.tocJson, []),
      features: safeJson<EntryFeatures>(chosen.featuresJson, defaultFeatures),
      renderVersion: chosen.renderVersion,
      renderMode: chosen.renderMode,
    };
  }

  async listTags(): Promise<TagDTO[]> {
    try {
      const rows = await this.db.select().from(tags);
      return rows.map((row) => ({ id: row.id, slug: row.slug, name: row.name }));
    } catch {
      return [];
    }
  }

  async listTagsWithCounts(
    locale: SupportedLocale,
    preloadedSite?: PublicSiteConfig,
  ): Promise<TagDTO[]> {
    const published = await this.listPublishedEntries(
      {
        locale,
        type: "post",
        limit: 500,
        offset: 0,
      },
      preloadedSite,
    );
    const counts = new Map<number, TagDTO>();
    for (const entry of published.items) {
      for (const tag of entry.tags) {
        const prev = counts.get(tag.id);
        if (prev) {
          prev.count = (prev.count ?? 0) + 1;
        } else {
          counts.set(tag.id, { ...tag, count: 1 });
        }
      }
    }
    return [...counts.values()].sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
  }

  async listMoments(
    limit = 20,
    offset = 0,
    locale?: SupportedLocale,
  ): Promise<{ items: MomentDTO[]; total: number }> {
    try {
      const rows = await this.db
        .select({
          moment: moments,
          authorName: users.displayName,
          authorAvatar: users.avatarUrl,
        })
        .from(moments)
        .innerJoin(users, eq(moments.authorId, users.id))
        .orderBy(desc(moments.createdAt), desc(moments.id));

      const mapped: MomentDTO[] = rows.map((r) => {
        const translations = safeJson<MomentTranslationsMap>(r.moment.translationsJson, {});
        const localized = locale ? translations[locale] : undefined;
        return {
          id: r.moment.id,
          authorId: r.moment.authorId,
          authorName: r.authorName,
          authorAvatar: r.authorAvatar,
          contentMd: localized?.contentMd ? localized.contentMd : r.moment.contentMd,
          renderedHtml: localized?.contentMd ? localized.renderedHtml : r.moment.renderedHtml,
          media: safeJson<string[]>(r.moment.mediaJson, []),
          translations,
          createdAt: r.moment.createdAt,
          updatedAt: r.moment.updatedAt,
        };
      });
      return {
        items: mapped.slice(offset, offset + limit),
        total: mapped.length,
      };
    } catch {
      return { items: [], total: 0 };
    }
  }

  async listApprovedFriends(): Promise<FriendDTO[]> {
    try {
      const rows = await this.db
        .select()
        .from(friends)
        .where(eq(friends.status, "approved"))
        .orderBy(friends.sortOrder, desc(friends.id));

      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        avatarUrl: row.avatarUrl,
        siteUrl: row.siteUrl,
        rssUrl: row.rssUrl,
        status: row.status,
        healthStatus: row.healthStatus,
        lastCheckedAt: row.lastCheckedAt,
        sortOrder: row.sortOrder,
        createdAt: row.createdAt,
      }));
    } catch {
      return [];
    }
  }

  async getEntryStats(entryId: number): Promise<EntryStatsDTO> {
    try {
      const rows = await this.db
        .select()
        .from(entryStats)
        .where(eq(entryStats.entryId, entryId))
        .limit(1);
      const row = rows[0];
      if (!row) {
        return { entryId, pv: 0, uv: 0 };
      }
      return {
        entryId,
        pv: row.pv,
        uv: estimateHllCount(row.hllData),
      };
    } catch {
      return { entryId, pv: 0, uv: 0 };
    }
  }

  async listApprovedComments(entryId: number): Promise<CommentDTO[]> {
    try {
      const rows = await this.db
        .select({
          comment: comments,
          userDisplayName: users.displayName,
          userAvatar: users.avatarUrl,
        })
        .from(comments)
        .leftJoin(users, eq(comments.userId, users.id))
        .where(and(eq(comments.entryId, entryId), eq(comments.status, "approved")))
        .orderBy(asc(comments.createdAt), asc(comments.id));

      return rows.map((r) => ({
        id: r.comment.id,
        entryId: r.comment.entryId,
        parentId: r.comment.parentId,
        authorName: r.userDisplayName ?? (r.comment.guestName || "Guest"),
        authorAvatar: r.userAvatar ?? null,
        authorWebsite: r.comment.guestWebsite || null,
        isRegisteredUser: Boolean(r.comment.userId),
        content: r.comment.content,
        status: r.comment.status,
        createdAt: r.comment.createdAt,
      }));
    } catch {
      return [];
    }
  }
}

export class HttpDataProvider implements ContentDataProvider {
  private readonly baseUrl: string;

  constructor(apiBaseUrl: string) {
    this.baseUrl = apiBaseUrl.replace(/\/+$/, "");
  }

  private async fetchJson<T>(path: string): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`);
    if (!response.ok) {
      throw new Error(`HttpDataProvider request failed (${response.status}) for ${path}`);
    }
    return (await response.json()) as T;
  }

  async getSiteContext(): Promise<PublicSiteConfig> {
    const data = await this.fetchJson<{ site: PublicSiteConfig }>("/api/v1/site");
    return data.site;
  }

  async listPublishedEntries(
    query: ListEntriesQuery,
    _preloadedSite?: PublicSiteConfig,
  ): Promise<ListEntriesResult> {
    const params = new URLSearchParams({
      locale: query.locale,
      type: query.type ?? "post",
      limit: String(query.limit ?? 10),
      offset: String(query.offset ?? 0),
    });
    if (query.tagSlug) {
      params.set("tag", query.tagSlug);
    }
    return this.fetchJson<ListEntriesResult>(`/api/v1/entries?${params.toString()}`);
  }

  async getEntryBySlug(
    slug: string,
    locale: SupportedLocale,
    _preloadedSite?: PublicSiteConfig,
  ): Promise<EntryDetailDTO | null> {
    const response = await fetch(
      `${this.baseUrl}/api/v1/entries/${encodeURIComponent(slug)}?locale=${encodeURIComponent(locale)}`,
    );
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`Failed to fetch entry ${slug}: ${response.status}`);
    }
    return (await response.json()) as EntryDetailDTO;
  }

  async listTags(): Promise<TagDTO[]> {
    const data = await this.fetchJson<{ items: TagDTO[] }>("/api/v1/tags");
    return data.items;
  }

  async listTagsWithCounts(
    _locale: SupportedLocale,
    _preloadedSite?: PublicSiteConfig,
  ): Promise<TagDTO[]> {
    return this.listTags();
  }

  async listApprovedComments(entryId: number): Promise<CommentDTO[]> {
    const data = await this.fetchJson<{ items: CommentDTO[] }>(
      `/api/v1/comments?entryId=${entryId}`,
    );
    return data.items;
  }

  async listMoments(
    limit = 20,
    offset = 0,
    locale?: SupportedLocale,
  ): Promise<{ items: MomentDTO[]; total: number }> {
    const localeParam = locale ? `&locale=${encodeURIComponent(locale)}` : "";
    return this.fetchJson<{ items: MomentDTO[]; total: number }>(
      `/api/v1/moments?limit=${limit}&offset=${offset}${localeParam}`,
    );
  }

  async listApprovedFriends(): Promise<FriendDTO[]> {
    const data = await this.fetchJson<{ items: FriendDTO[] }>("/api/v1/friends");
    return data.items;
  }

  async getEntryStats(entryId: number): Promise<EntryStatsDTO> {
    return this.fetchJson<EntryStatsDTO>(`/api/v1/analytics/stats/${entryId}`);
  }

  async getThemeSettings(themeId: string): Promise<ThemeSettingValues> {
    const site = await this.getSiteContext();
    return site.activeThemeId === themeId ? site.themeSettings : {};
  }
}
