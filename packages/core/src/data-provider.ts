import type {
  EntryDetailDTO,
  EntryFeatures,
  EntrySummaryDTO,
  EntryType,
  PublicSiteConfig,
  SupportedLocale,
  TagDTO,
  ThemeSettingValues,
  TocItem,
} from "@rin/contracts";
import {
  createDb,
  entries,
  entryTags,
  entryTranslations,
  type RinDatabase,
  siteSettings,
  tags,
  users,
} from "@rin/db";
import { and, desc, eq, inArray } from "drizzle-orm";
import { DEFAULT_PUBLIC_SITE_CONFIG, parseSiteSettingsRows, SETTING_KEYS } from "./settings.ts";

export interface ListEntriesQuery {
  locale: SupportedLocale;
  type?: EntryType;
  limit?: number;
  offset?: number;
}

export interface ListEntriesResult {
  items: EntrySummaryDTO[];
  total: number;
}

export interface ContentDataProvider {
  getSiteContext(): Promise<PublicSiteConfig>;
  listPublishedEntries(query: ListEntriesQuery): Promise<ListEntriesResult>;
  getEntryBySlug(slug: string, locale: SupportedLocale): Promise<EntryDetailDTO | null>;
  listTags(): Promise<TagDTO[]>;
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
      const rows = await this.db
        .select({ key: siteSettings.key, valueJson: siteSettings.valueJson })
        .from(siteSettings)
        .where(eq(siteSettings.isPublic, true));
      return parseSiteSettingsRows(rows);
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

  async listPublishedEntries(query: ListEntriesQuery): Promise<ListEntriesResult> {
    const site = await this.getSiteContext();
    const type = query.type ?? "post";
    const limit = query.limit ?? site.pageSize;
    const offset = query.offset ?? 0;

    let entryRows: Array<typeof entries.$inferSelect> = [];
    try {
      entryRows = await this.db
        .select()
        .from(entries)
        .where(
          and(eq(entries.type, type), eq(entries.status, "published"), eq(entries.listed, true)),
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
      this.db.select().from(entryTranslations).where(inArray(entryTranslations.entryId, entryIds)),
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

    const translationsByEntry = new Map<number, Array<typeof entryTranslations.$inferSelect>>();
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

      const chosen = exact ?? list.find((t) => t.locale === defaultLocale) ?? list[0];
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

  async getEntryBySlug(slug: string, locale: SupportedLocale): Promise<EntryDetailDTO | null> {
    const site = await this.getSiteContext();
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
      this.db.select().from(entryTranslations).where(eq(entryTranslations.entryId, entryRow.id)),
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

    const chosen =
      translationRows.find((t) => t.locale === locale) ??
      translationRows.find((t) => t.locale === site.i18n.defaultLocale) ??
      translationRows[0];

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

  async listPublishedEntries(query: ListEntriesQuery): Promise<ListEntriesResult> {
    const params = new URLSearchParams({
      locale: query.locale,
      type: query.type ?? "post",
      limit: String(query.limit ?? 10),
      offset: String(query.offset ?? 0),
    });
    return this.fetchJson<ListEntriesResult>(`/api/v1/entries?${params.toString()}`);
  }

  async getEntryBySlug(slug: string, locale: SupportedLocale): Promise<EntryDetailDTO | null> {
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

  async getThemeSettings(themeId: string): Promise<ThemeSettingValues> {
    const site = await this.getSiteContext();
    return site.activeThemeId === themeId ? site.themeSettings : {};
  }
}
