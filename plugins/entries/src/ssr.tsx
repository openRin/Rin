/** @jsxImportSource @openrin/jsx */

import { type EntryDetailDTO, matchEntryPermalinkPath } from "@openrin/blog-core/contracts";
import * as reader from "@openrin/blog-core/fast-reader";
import type * as blog from "@openrin/blog-core/theme";
import type { PublicSiteConfig, SupportedLocale } from "@openrin/contracts/lite";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import * as kernel from "@openrin/plugin-kernel/ssr";
import * as provenance from "@openrin/server/input-provenance";
import type { RinTheme, ThemeBaseSlots, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { registerEntriesPublicI18n } from "./i18n/public.ts";
import { ENTRIES_SETTING_PROVENANCE_RULES, ENTRIES_TABLE_PROVENANCE_RULES } from "./provenance.ts";
import { resolveEntryNavSite } from "./server/entry-nav.ts";

registerEntriesPublicI18n();

const PAGE_PATH_RE = /^\/page\/([1-9]\d{0,4})$/;
type HomeData = Omit<blog.HomePageViewModel, "site">;
type ArchiveData = Omit<blog.ArchivePageViewModel, "site">;
type EntryExtras = Record<string, unknown> & {
  [kernel.PROSE_EMBEDS_EXTRAS_KEY]?: kernel.SsrLoadedProseEmbeds;
};
type DetailData = Omit<blog.EntryPageViewModel, "site"> & { extras?: EntryExtras };

function batchContext(ctx: kernel.SsrPageMatchContext, kind: "entry" | "entries") {
  const db = ctx.db as unknown as D1Database;
  const preloadedSite = ctx.preloadedSite as unknown as PublicSiteConfig | undefined;
  const hint = (ctx.siteHint as Partial<PublicSiteConfig> | undefined) ?? preloadedSite;
  const fallback = hint?.i18n?.defaultLocale ?? "en";
  const locale = (ctx.locale ?? fallback) as SupportedLocale;
  const contributors = (ctx.getBatchContributors?.(kind) ?? []) as reader.FastBatchContributor[];
  return { db, preloadedSite, hint, fallback, locale, contributors };
}

async function loadPosts(ctx: kernel.SsrPageMatchContext, page: number, limit?: number) {
  const { db, preloadedSite, hint, locale, contributors } = batchContext(ctx, "entries");
  const pageSize = limit ?? hint?.pageSize ?? 10;
  const batch = await reader.fetchPublishedEntriesBatchFast(db, {
    type: "post",
    preloadedSite,
    contributors,
    pagination: { limit: pageSize, offset: (page - 1) * pageSize, locale },
  });
  const { items: entries, total } = batch.mapEntries(locale);
  const site = batch.site as unknown as Record<string, unknown>;
  return { data: { entries, total, page, pageSize }, site };
}

function renderList(name: "Home" | "Archive") {
  return (ctx: kernel.SsrPageRenderContext<HomeData | ArchiveData>) => {
    const { theme, site, data, slots, render } = ctx;
    const model = { site: site as unknown as ThemeSiteViewModel, ...data };
    return (theme as unknown as RinTheme).pages[name]?.({ model, slots, render: render as never });
  };
}

const home: kernel.SsrPageDefinition<HomeData> = {
  id: "entries:home",
  priority: 10,
  mode: "home",
  match(path): Record<string, string> | null {
    if (path === "/") return {};
    const page = path.match(PAGE_PATH_RE)?.[1];
    return page ? { page } : null;
  },
  load(ctx, params) {
    const page = Number(params.page || ctx.url.searchParams.get("page"));
    return loadPosts(ctx, Number.isSafeInteger(page) && page > 0 ? page : 1);
  },
  needsEnhancer({ entries }, site) {
    if (site.blurhashEnabled === false) return false;
    return entries.some(
      ({ coverBlurhash, coverImage }) => coverBlurhash || coverImage?.includes("#blurhash="),
    );
  },
  render: renderList("Home"),
};

const archive: kernel.SsrPageDefinition<ArchiveData> = {
  id: "entries:archive",
  priority: 10,
  mode: "archive",
  match: (path) => (path === "/archive" ? {} : null),
  async load(ctx) {
    const { data, site } = await loadPosts(ctx, 1, 500);
    const byYear = Map.groupBy(
      data.entries,
      ({ publishedAt, updatedAt }) => (publishedAt ?? updatedAt).slice(0, 4) || "Unknown",
    );
    const groups = [...byYear]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([year, entries]) => ({ year, entries }));
    return { data: { groups }, site };
  },
  render: renderList("Archive"),
};

function hasEmbeds(entry: EntryDetailDTO) {
  return !entry.isProtected && entry.renderedHtml?.includes("data-rin-embed=");
}

function proseFlags({ features, renderedHtml: html }: EntryDetailDTO) {
  return {
    "data-has-code": features.hasCode || html.includes("<pre"),
    "data-has-math":
      features.hasMath || html.includes("data-rin-math=") || html.includes('class="katex'),
    "data-has-mermaid": features.hasMermaid || html.includes('data-language="mermaid"'),
    "data-has-images": features.hasImages || html.includes("<img"),
    "data-has-tables": html.includes("<table"),
    "data-has-live": Boolean(features.hasLive) || html.includes('data-rin-live="1"'),
  };
}

const detail: kernel.SsrPageDefinition<DetailData> = {
  id: "entries:detail",
  priority: -100,
  mode: "entry",
  slots: ["entry:meta", "entry:before-content", "entry:after-prose", "entry:after-content"],
  match(path) {
    const matched = matchEntryPermalinkPath(path);
    return matched && { ...matched };
  },
  async load(ctx, { lookup, type, decodedPath }) {
    if (!lookup || typeof ctx.db?.batch !== "function") return null;
    const { db, preloadedSite, locale, contributors, fallback } = batchContext(ctx, "entry");
    const readDeps = provenance.getActiveReadTraceDeps(db);
    const hadEntriesList = readDeps?.has("entries:list") ?? false;
    const expectedType = type === "post" ? "post" : "page";
    const batch = await reader.fetchEntryPageFast(db, lookup, preloadedSite, {
      type: expectedType,
      contributors,
      includeContentMd: false,
      locale,
    });
    const data = batch.buildEntry(locale);
    if (data?.entry.type !== expectedType) return null;

    const { entry } = data;
    if (readDeps) {
      if (!hadEntriesList) readDeps.delete("entries:list");
      readDeps.add(`entry:${entry.id}`);
    }
    if (hasEmbeds(entry) && ctx.loadProseEmbeds) {
      const embeds = await ctx.loadProseEmbeds(entry.renderedHtml, {
        entry: entry as unknown as Record<string, unknown>,
        locale,
      });
      if (embeds) {
        for (const result of [data, batch]) {
          if (!result.extras || typeof result.extras !== "object") result.extras = {};
          result.extras[kernel.PROSE_EMBEDS_EXTRAS_KEY] = embeds;
        }
      }
    }

    const site = batch.site as unknown as Record<string, unknown>;
    const defaultLocale = batch.site.i18n?.defaultLocale ?? fallback;
    if (entry.type === "post" && decodedPath && entry.path && decodedPath !== entry.path) {
      const target = buildLocalizedPath(entry.path, locale, defaultLocale);
      const location = target.split("/").map(encodeURIComponent).join("/") + ctx.url.search;
      const rawResponse = {
        body: "",
        contentType: "text/plain; charset=utf-8",
        status: 301,
        cacheControl: "public, max-age=300",
        headers: { Location: location },
      };
      return { data, site, rawResponse };
    }
    const extras = data.extras ?? batch.extras ?? {};
    const slotModel = { ...data, extras, locale, defaultLocale, siteOrigin: ctx.url.origin };
    return { data, site, slotModel };
  },
  prepare({ entry }, site, bodyEndNodes) {
    const flags = entry.isProtected ? {} : proseFlags(entry);
    if (!entry.isProtected && !Object.values(flags).some(Boolean)) return false;
    const { t } = site as unknown as ThemeSiteViewModel;
    bodyEndNodes.push(
      <div
        hidden
        data-rin-prose-enhance=""
        data-copy-label={t("entry.copyCode")}
        data-copied-label={t("entry.copiedCode")}
        data-expand-table-label={t("entry.expandTable")}
        {...flags}
      />,
    );
    return true;
  },
  render({ data, theme, site, render, slots, renderProseEmbeds }) {
    const modelSite = resolveEntryNavSite(data.entry, site as unknown as ThemeSiteViewModel);
    const { stats, comments, extras = {} } = data;
    let { entry } = data;
    if (hasEmbeds(entry) && renderProseEmbeds) {
      const loaded = extras[kernel.PROSE_EMBEDS_EXTRAS_KEY];
      const context = { site: modelSite, entry, extras };
      const renderedHtml = renderProseEmbeds(entry.renderedHtml, loaded, context);
      entry = { ...entry, renderedHtml };
    }
    const model: blog.EntryPageViewModel = { site: modelSite, entry, stats, comments };
    const { extra } = slots as ThemeBaseSlots;
    const entrySlots = {
      ...slots,
      entryMeta: extra?.["entry:meta"],
      beforeContent: extra?.["entry:before-content"],
      afterProse: extra?.["entry:after-prose"],
      afterContent: extra?.["entry:after-content"],
    };
    const { pages } = theme as unknown as RinTheme;
    return pages.Entry?.({ model, slots: entrySlots, render: render as never });
  },
};

const countQueries = [
  "SELECT COUNT(*) AS count FROM v_public_listed_entries",
  `SELECT COUNT(*) AS count FROM entries e WHERE ${reader.PUBLIC_ENTRY_LISTED_SQL}`,
];

const siteStats: kernel.SsrLiveFragmentDefinition = {
  cacheable: true,
  maxAge: 30,
  async render({ db }) {
    let count = 0;
    for (const query of countQueries) {
      try {
        const row = await db?.prepare(query).first<{ count: number }>();
        count = Number(row?.count ?? 0);
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!reader.isMissingTableError(err) && !/no such view/i.test(message)) throw err;
      }
    }
    return `<span class="rin-live-stats" data-count="${count}">${count}</span>`;
  },
};

export const entriesSsrPlugin = kernel.defineSsrPlugin({
  id: "entries",
  inject: { required: ["ssr"] },
  apply(ctx) {
    const ssr = ctx.require("ssr");
    for (const rule of ENTRIES_TABLE_PROVENANCE_RULES)
      ctx.onDispose(provenance.registerTableProvenance(rule));
    for (const rule of ENTRIES_SETTING_PROVENANCE_RULES)
      ctx.onDispose(provenance.registerSettingProvenance(rule));

    for (const { key, order, ...item } of [
      { key: "nav.home", path: "/", order: 0, activePatterns: [PAGE_PATH_RE] },
      { key: "nav.archive", path: "/archive", order: 10 },
    ] as const) {
      const navItem: kernel.SsrNavItemProvider = (site) => ({
        ...item,
        label: (site as unknown as ThemeSiteViewModel).t(key),
      });
      ctx.onDispose(ssr.addNavItem(navItem, { order }));
    }
    ctx.onDispose(
      ssr.addSlot("body:end", ({ mode, site, renderIsland }) => {
        if (mode !== "entry") return null;
        const props = { locale: site.locale };
        return renderIsland({ name: "EntryAdminActions", hydrate: "idle", props });
      }),
    );
    ctx.onDispose(ssr.addPage(home));
    ctx.onDispose(ssr.addPage(archive));
    ctx.onDispose(ssr.addPage(detail));

    ctx.onDispose(ssr.addLiveFragment("site:stats", siteStats));
  },
});

export default entriesSsrPlugin;
