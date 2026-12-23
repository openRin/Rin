/** @jsxImportSource @openrin/jsx */

import {
  buildEntryPath,
  type EntrySummaryDTO,
  getPostPermalinkFormatFromSite,
  matchEntryPermalinkPath,
} from "@openrin/blog-core/contracts";
import {
  type FastBatchContributor,
  fetchEntryPageFast,
  fetchPublishedEntriesBatchFast,
  isMissingTableError,
} from "@openrin/blog-core/fast-reader";
import type {
  ArchivePageViewModel,
  EntryPageSlots,
  EntryPageViewModel,
} from "@openrin/blog-core/theme";
import type { PublicSiteConfig, SupportedLocale } from "@openrin/contracts/lite";
import { buildLocalizedPath } from "@openrin/i18n/routing";
import {
  defineSsrPlugin,
  PROSE_EMBEDS_EXTRAS_KEY,
  type SsrLoadedProseEmbeds,
  type SsrRegistryService,
} from "@openrin/plugin-kernel/ssr";
import {
  registerSettingProvenance,
  registerTableProvenance,
} from "@openrin/server/input-provenance";
import type { RinTheme, ThemeBaseSlots, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { registerEntriesPublicI18n } from "./i18n/public.ts";
import { ENTRIES_SETTING_PROVENANCE_RULES, ENTRIES_TABLE_PROVENANCE_RULES } from "./provenance.ts";
import { resolveEntryNavSite } from "./server/entry-nav.ts";

registerEntriesPublicI18n();

function isMissingTableOrViewError(err: unknown): boolean {
  if (isMissingTableError(err)) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /no such view/i.test(msg);
}

const PAGE_PATH_RE = /^\/page\/([1-9]\d{0,4})$/;

function entriesNeedBlurHashEnhancer(
  entries: readonly EntrySummaryDTO[],
  site: Record<string, unknown>,
): boolean {
  if (site.blurhashEnabled === false) return false;
  return entries.some(
    (entry) => Boolean(entry.coverBlurhash) || Boolean(entry.coverImage?.includes("#blurhash=")),
  );
}

function encodeLocationPath(path: string): string {
  return path
    .split("/")
    .map((seg, i) => (i === 0 ? "" : encodeURIComponent(seg)))
    .join("/");
}

interface HomePageData {
  readonly entries: EntrySummaryDTO[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

interface ArchivePageData {
  readonly groups: ArchivePageViewModel["groups"];
}

type BuiltEntryDetail = NonNullable<
  ReturnType<Awaited<ReturnType<typeof fetchEntryPageFast>>["buildEntry"]>
>;

export const entriesSsrPlugin = defineSsrPlugin({
  id: "entries",
  inject: { required: ["ssr"] },
  apply(ctx) {
    const ssr = ctx.require("ssr") as SsrRegistryService;
    for (const rule of ENTRIES_TABLE_PROVENANCE_RULES) {
      ctx.onDispose(registerTableProvenance(rule));
    }
    for (const rule of ENTRIES_SETTING_PROVENANCE_RULES) {
      ctx.onDispose(registerSettingProvenance(rule));
    }

    ctx.onDispose(
      ssr.addNavItem(
        (site) => ({
          label: (site as unknown as ThemeSiteViewModel).t("nav.home"),
          path: "/",
          activePatterns: [PAGE_PATH_RE],
        }),
        { order: 0 },
      ),
    );
    ctx.onDispose(
      ssr.addNavItem(
        (site) => ({
          label: (site as unknown as ThemeSiteViewModel).t("nav.archive"),
          path: "/archive",
        }),
        { order: 10 },
      ),
    );
    ctx.onDispose(
      ssr.addSlot("body:end", ({ mode, site, renderIsland }) => {
        if (mode !== "entry") return null;
        const s = site as unknown as ThemeSiteViewModel;
        return renderIsland({
          name: "EntryAdminActions",
          hydrate: "idle",
          props: { locale: s.locale },
        });
      }),
    );

    ctx.onDispose(
      ssr.addPage<HomePageData>({
        id: "entries:home",
        priority: 10,
        mode: "home",
        match: (path): Record<string, string> | null => {
          if (path === "/") return {};
          const m = path.match(PAGE_PATH_RE);
          return m ? { page: m[1]! } : null;
        },
        async load(matchCtx, params) {
          const preloadedSite = matchCtx.preloadedSite as unknown as PublicSiteConfig | undefined;
          const siteHint = (matchCtx.siteHint ?? matchCtx.preloadedSite) as unknown as
            | PublicSiteConfig
            | undefined;
          const rawPage = params.page
            ? Number(params.page)
            : Number(matchCtx.url.searchParams.get("page"));
          const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 1;
          const pageSize = siteHint?.pageSize ?? 10;
          const locale = (matchCtx.locale ??
            siteHint?.i18n?.defaultLocale ??
            "en") as SupportedLocale;
          const contributors = (matchCtx.getBatchContributors?.("entries") ??
            []) as FastBatchContributor[];

          const batch = await fetchPublishedEntriesBatchFast(matchCtx.db as unknown as D1Database, {
            type: "post",
            preloadedSite,
            contributors,
            pagination: {
              limit: pageSize,
              offset: (page - 1) * pageSize,
              locale,
            },
          });
          const { items, total } = batch.mapEntries(locale);
          return {
            data: { entries: items, total, page, pageSize },
            site: batch.site as unknown as Record<string, unknown>,
          };
        },
        needsEnhancer: (data, site) => entriesNeedBlurHashEnhancer(data.entries, site),
        render({ data, theme, site, render, slots }) {
          return (theme as unknown as RinTheme).pages.Home?.({
            model: { site: site as unknown as ThemeSiteViewModel, ...data },
            slots: slots as never,
            render: render as never,
          });
        },
      }),
    );

    ctx.onDispose(
      ssr.addPage<ArchivePageData>({
        id: "entries:archive",
        priority: 10,
        mode: "archive",
        match: (path) => (path === "/archive" ? {} : null),
        async load(matchCtx) {
          const preloadedSite = matchCtx.preloadedSite as unknown as PublicSiteConfig | undefined;
          const siteHint = (matchCtx.siteHint ?? matchCtx.preloadedSite) as unknown as
            | PublicSiteConfig
            | undefined;
          const locale = (matchCtx.locale ??
            siteHint?.i18n?.defaultLocale ??
            "en") as SupportedLocale;
          const contributors = (matchCtx.getBatchContributors?.("entries") ??
            []) as FastBatchContributor[];

          const batch = await fetchPublishedEntriesBatchFast(matchCtx.db as unknown as D1Database, {
            type: "post",
            preloadedSite,
            contributors,
            pagination: { limit: 500, offset: 0, locale },
          });
          const { items } = batch.mapEntries(locale);
          const byYear = new Map<string, typeof items>();
          for (const item of items) {
            const year = (item.publishedAt ?? item.updatedAt).slice(0, 4) || "Unknown";
            const list = byYear.get(year) ?? [];
            list.push(item);
            byYear.set(year, list);
          }
          const groups = [...byYear.entries()]
            .sort(([a], [b]) => b.localeCompare(a))
            .map(([year, entries]) => ({ year, entries }));
          return {
            data: { groups },
            site: batch.site as unknown as Record<string, unknown>,
          };
        },
        render({ data, theme, site, render, slots }) {
          return (theme as unknown as RinTheme).pages.Archive?.({
            model: { site: site as unknown as ThemeSiteViewModel, groups: data.groups },
            slots: slots as never,
            render: render as never,
          });
        },
      }),
    );

    ctx.onDispose(
      ssr.addPage<BuiltEntryDetail>({
        id: "entries:detail",
        priority: -100,
        mode: "entry",
        slots: ["entry:meta", "entry:before-content", "entry:after-prose", "entry:after-content"],
        match: (path) => {
          const matched = matchEntryPermalinkPath(path);
          if (!matched) return null;
          return {
            type: matched.type,
            lookup: matched.lookup,
            decodedPath: matched.decodedPath,
          };
        },
        async load(matchCtx, params) {
          const lookup = params.lookup ?? "";
          if (!lookup) return null;

          const db = matchCtx.db as unknown as D1Database | undefined;
          if (!db || typeof db.batch !== "function") return null;

          const preloadedSite = matchCtx.preloadedSite as unknown as PublicSiteConfig | undefined;
          const siteHint = (matchCtx.siteHint ?? matchCtx.preloadedSite) as unknown as
            | PublicSiteConfig
            | undefined;
          const expectedType = params.type === "post" ? "post" : "page";
          const locale = (matchCtx.locale ??
            siteHint?.i18n?.defaultLocale ??
            "en") as SupportedLocale;
          const contributors = (matchCtx.getBatchContributors?.("entry") ??
            []) as FastBatchContributor[];

          const batch = await fetchEntryPageFast(db, lookup, preloadedSite, {
            type: expectedType,
            contributors,
            includeContentMd: false,
            locale,
          });
          const built = batch.buildEntry(locale);
          if (!built || built.entry.type !== expectedType) {
            return null;
          }
          if (
            !built.entry.isProtected &&
            built.entry.renderedHtml?.includes("data-rin-embed=") &&
            matchCtx.loadProseEmbeds
          ) {
            const proseEmbeds = await matchCtx.loadProseEmbeds(built.entry.renderedHtml, {
              entry: built.entry as unknown as Record<string, unknown>,
              locale,
            });
            if (proseEmbeds) {
              const extras =
                built.extras && typeof built.extras === "object"
                  ? (built.extras as Record<string, unknown>)
                  : {};
              extras[PROSE_EMBEDS_EXTRAS_KEY] = proseEmbeds;
              built.extras = extras;
              const batchExtras =
                batch.extras && typeof batch.extras === "object"
                  ? (batch.extras as Record<string, unknown>)
                  : {};
              batchExtras[PROSE_EMBEDS_EXTRAS_KEY] = proseEmbeds;
              batch.extras = batchExtras;
            }
          }
          const defaultLocale = (batch.site.i18n?.defaultLocale ??
            siteHint?.i18n?.defaultLocale ??
            "en") as SupportedLocale;
          if (built.entry.type === "post") {
            const canonicalPath = buildEntryPath(
              built.entry,
              getPostPermalinkFormatFromSite(batch.site),
            );
            if (params.decodedPath && params.decodedPath !== canonicalPath) {
              const localizedTarget = buildLocalizedPath(canonicalPath, locale, defaultLocale);
              return {
                data: built,
                site: batch.site as unknown as Record<string, unknown>,
                rawResponse: {
                  body: "",
                  contentType: "text/plain; charset=utf-8",
                  status: 301,
                  cacheControl: "public, max-age=300",
                  headers: {
                    Location: `${encodeLocationPath(localizedTarget)}${matchCtx.url.search}`,
                  },
                },
              };
            }
          }
          return {
            data: built,
            site: batch.site as unknown as Record<string, unknown>,
            slotModel: {
              entry: built.entry,
              stats: built.stats,
              comments: built.comments,
              extras: built.extras ?? batch.extras ?? {},
              locale,
              defaultLocale,
              siteOrigin: matchCtx.url.origin,
            },
          };
        },
        prepare(data, site, bodyEndNodes) {
          const { entry } = data;
          const { t } = site as unknown as ThemeSiteViewModel;
          if (entry.isProtected) {
            bodyEndNodes.push(
              <div
                hidden
                data-rin-prose-enhance=""
                data-copy-label={t("entry.copyCode")}
                data-copied-label={t("entry.copiedCode")}
                data-expand-table-label={t("entry.expandTable")}
              />,
            );
            return true;
          }
          const hasCode = entry.features.hasCode || entry.renderedHtml.includes("<pre");
          const hasMath =
            entry.features.hasMath ||
            entry.renderedHtml.includes("data-rin-math=") ||
            entry.renderedHtml.includes('class="katex');
          const hasMermaid =
            entry.features.hasMermaid || entry.renderedHtml.includes('data-language="mermaid"');
          const hasImages = entry.features.hasImages || entry.renderedHtml.includes("<img");
          const hasTables = entry.renderedHtml.includes("<table");
          const hasLive =
            Boolean(entry.features.hasLive) || entry.renderedHtml.includes('data-rin-live="1"');

          if (hasCode || hasMath || hasMermaid || hasImages || hasTables || hasLive) {
            bodyEndNodes.push(
              <div
                hidden
                data-rin-prose-enhance=""
                data-copy-label={t("entry.copyCode")}
                data-copied-label={t("entry.copiedCode")}
                data-expand-table-label={t("entry.expandTable")}
                data-has-code={hasCode}
                data-has-math={hasMath}
                data-has-mermaid={hasMermaid}
                data-has-images={hasImages}
                data-has-tables={hasTables}
                data-has-live={hasLive}
              />,
            );
          }

          return hasCode || hasMath || hasMermaid || hasImages || hasTables || hasLive;
        },
        render({ data, theme, site, render, slots, renderProseEmbeds }) {
          const t = theme as unknown as RinTheme;
          const s = resolveEntryNavSite(data.entry, site as unknown as ThemeSiteViewModel);
          const baseSlots = slots as unknown as ThemeBaseSlots;
          const entrySlots: EntryPageSlots = {
            ...baseSlots,
            entryMeta: baseSlots.extra?.["entry:meta"],
            beforeContent: baseSlots.extra?.["entry:before-content"],
            afterProse: baseSlots.extra?.["entry:after-prose"],
            afterContent: baseSlots.extra?.["entry:after-content"],
          };
          const loadedEmbeds = (data.extras as Record<string, unknown> | undefined)?.[
            PROSE_EMBEDS_EXTRAS_KEY
          ] as SsrLoadedProseEmbeds | undefined;
          const resolvedEntry =
            !data.entry.isProtected &&
            data.entry.renderedHtml?.includes("data-rin-embed=") &&
            renderProseEmbeds
              ? {
                  ...data.entry,
                  renderedHtml: renderProseEmbeds(data.entry.renderedHtml, loadedEmbeds, {
                    site: s as unknown as Record<string, unknown>,
                    entry: data.entry as unknown as Record<string, unknown>,
                    extras: data.extras ?? {},
                  }),
                }
              : data.entry;
          const model: EntryPageViewModel = {
            site: s,
            entry: resolvedEntry,
            stats: data.stats,
            comments: data.comments,
          };
          return t.pages.Entry?.({ model, slots: entrySlots, render: render as never });
        },
      }),
    );

    ctx.onDispose(
      ssr.addLiveFragment("site:stats", {
        cacheable: true,
        maxAge: 30,
        async render({ db }) {
          try {
            if (!db) return `<span class="rin-live-stats" data-count="0">0</span>`;
            let row: { count?: number } | null;
            try {
              row = await db
                .prepare("SELECT COUNT(*) AS count FROM v_public_listed_entries")
                .first<{ count?: number }>();
            } catch (err) {
              if (!isMissingTableOrViewError(err)) throw err;
              row = await db
                .prepare(
                  "SELECT COUNT(*) AS count FROM entries WHERE status = 'published' AND listed = 1 AND (published_at IS NULL OR published_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
                )
                .first<{ count?: number }>();
            }
            const count = Number(row?.count ?? 0);
            return `<span class="rin-live-stats" data-count="${count}">${count}</span>`;
          } catch (err) {
            if (!isMissingTableOrViewError(err)) throw err;
            return `<span class="rin-live-stats" data-count="0">0</span>`;
          }
        },
      }),
    );
  },
});

export default entriesSsrPlugin;
