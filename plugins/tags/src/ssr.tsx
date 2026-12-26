/** @jsxImportSource @openrin/jsx */

import type { EntrySummaryDTO, EntryType, TagDTO } from "@openrin/blog-core/contracts";
import {
  type FastD1Client,
  fetchPublishedEntriesBatchFast,
  isMissingTableError,
  PUBLIC_ENTRY_LISTED_SQL,
  parseSiteBatch,
  SITE_SQL,
} from "@openrin/blog-core/fast-reader";
import type { SupportedLocale } from "@openrin/contracts/lite";
import { DEFAULT_PUBLIC_SITE_CONFIG } from "@openrin/core";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import { getActiveReadTraceDeps, registerTableProvenance } from "@openrin/server/input-provenance";
import type { RinTheme, ThemeSiteViewModel } from "@openrin/theme-sdk";
import { registerTagsPublicI18n } from "./i18n/public.ts";
import { TAG_RULES } from "./provenance.ts";
import { tagsEntriesContributor, tagsEntryContributor } from "./server/contributors.ts";
import { renderTagDetailFallback, renderTagsIndexFallback } from "./ssr/fallbacks.tsx";

registerTagsPublicI18n();

const TAG_DETAIL_RE = /^\/tags\/([^/]+?)(?:\/page\/([1-9]\d{0,4}))?$/;

function entriesNeedBlurHashEnhancer(
  entries: readonly EntrySummaryDTO[],
  site: Record<string, unknown>,
): boolean {
  if (site.blurhashEnabled === false) return false;
  return entries.some(
    (entry) => Boolean(entry.coverBlurhash) || Boolean(entry.coverImage?.includes("#blurhash=")),
  );
}

function parseTagPage(rawPathPage: string | undefined, rawQueryPage: string | null): number | null {
  if (rawPathPage !== undefined) {
    const parsed = Number(rawPathPage);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  if (rawQueryPage === null || rawQueryPage === "") return 1;
  if (!/^[1-9]\d{0,4}$/.test(rawQueryPage)) return null;
  const parsed = Number(rawQueryPage);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export default defineSsrPlugin({
  id: "tags",
  inject: { required: ["ssr"], optional: ["ssrMedia"] },
  apply(ctx) {
    const ssr = ctx.require("ssr");
    const ssrMedia = ctx.service("ssrMedia");
    for (const rule of TAG_RULES) ctx.onDispose(registerTableProvenance(rule));
    ctx.onDispose(
      ssr.addNavItem(
        (site) => {
          const s = site as unknown as ThemeSiteViewModel;
          return {
            label: s.t("nav.tags"),
            path: "/tags",
            activePatterns: [/^\/tags\/.+/],
          };
        },
        { order: 10 },
      ),
    );

    ctx.onDispose(
      ssr.extendPageBatch("entries", ({ db, params }) => {
        const session = db as unknown as FastD1Client;
        const type = (params.type ?? "post") as EntryType;
        const tagSlug = typeof params.tagSlug === "string" ? params.tagSlug : undefined;
        const entryIds = Array.isArray(params.entryIds) ? (params.entryIds as number[]) : undefined;
        const pageSubQuery =
          typeof params.pageSubQuery === "string" ? params.pageSubQuery : undefined;
        const pageBindArgs = Array.isArray(params.pageBindArgs)
          ? (params.pageBindArgs as (string | number)[])
          : undefined;
        const filterPlan = tagsEntriesContributor.buildFilter?.(session, { type, tagSlug });
        const stmts =
          tagsEntriesContributor.buildStatements?.(session, {
            type,
            tagSlug,
            entryIds,
            pageSubQuery,
            pageBindArgs,
          }) ?? [];
        return {
          filter: filterPlan
            ? {
                whereSql: filterPlan.whereSql,
                whereArgs: filterPlan.whereArgs,
                rtt1Statements: filterPlan.rtt1Statements as never[],
                parseRtt1: filterPlan.parseRtt1
                  ? (results, state) => {
                      filterPlan.parseRtt1!(results as never[], 0, state as never);
                    }
                  : undefined,
              }
            : null,
          statements: stmts as never[],
          parse(results, state) {
            tagsEntriesContributor.parseResults?.(
              results as never[],
              0,
              state as never,
              undefined,
              stmts.length,
            );
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.extendPageBatch("entry", ({ db, params }) => {
        const deps = getActiveReadTraceDeps(db);
        const coarse = ["tags:list", "entry_tags:list"].filter((tag) => !deps?.has(tag));
        const subQuery = params.subQuery as string | undefined;
        const bindArgs = params.bindArgs as (string | number)[] | undefined;
        if (!subQuery || !bindArgs) return null;
        const stmts =
          tagsEntryContributor.buildStatements?.(db as unknown as FastD1Client, {
            type: "post",
            subQuery,
            bindArgs,
          }) ?? [];
        return {
          statements: stmts as never[],
          parse(results, state) {
            if (deps) {
              for (const tag of coarse) deps.delete(tag);
              for (const row of results[0]?.results ?? []) {
                const id = (row as { tag_id: number }).tag_id;
                if (id) deps.add(`tag:${id}`);
              }
            }
            tagsEntryContributor.parseResults?.(results as never[], 0, state as never);
          },
        };
      }),
    );

    ctx.onDispose(
      ssr.addPage({
        id: "tags-index",
        match: (path) => (path === "/tags" ? {} : null),
        async load({ db, preloadedSite }) {
          const tagsSql = `SELECT tg.id, tg.slug, tg.name, COUNT(et.entry_id) AS count FROM tags tg INNER JOIN entry_tags et ON et.tag_id = tg.id INNER JOIN entries e ON e.id = et.entry_id WHERE e.type = 'post' AND ${PUBLIC_ENTRY_LISTED_SQL} GROUP BY tg.id, tg.slug, tg.name ORDER BY count DESC, tg.name ASC`;
          if (preloadedSite) {
            try {
              const tagsRes = await db.prepare(tagsSql).all<TagDTO>();
              return {
                data: { tags: tagsRes.results ?? [] },
                site: preloadedSite,
              };
            } catch (err) {
              if (!isMissingTableError(err)) throw err;
              return {
                data: { tags: [] },
                site: preloadedSite,
              };
            }
          }
          try {
            const [siteRes, tagsRes] = await db.batch([db.prepare(SITE_SQL), db.prepare(tagsSql)]);
            const site = parseSiteBatch([siteRes] as unknown as D1Result<unknown>[]);
            return {
              data: { tags: (tagsRes?.results ?? []) as unknown as TagDTO[] },
              site: site as unknown as Record<string, unknown>,
            };
          } catch (err) {
            if (!isMissingTableError(err)) throw err;
            let site: Record<string, unknown> = DEFAULT_PUBLIC_SITE_CONFIG as unknown as Record<
              string,
              unknown
            >;
            try {
              const siteRes = await db.prepare(SITE_SQL).all<unknown>();
              site = parseSiteBatch([
                siteRes,
              ] as unknown as D1Result<unknown>[]) as unknown as Record<string, unknown>;
            } catch (siteErr) {
              if (!isMissingTableError(siteErr)) throw siteErr;
            }
            return {
              data: { tags: [] },
              site,
            };
          }
        },
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const d = data as { tags: TagDTO[] };
          if (t.pages.Tags) {
            return t.pages.Tags({
              model: { site: s, tags: d.tags },
              slots: slots as never,
              render: render as never,
            });
          }
          return renderTagsIndexFallback({
            tags: d.tags,
            theme: t,
            site: s,
            slots,
            render,
          });
        },
      }),
    );

    ctx.onDispose(
      ssr.addPage({
        id: "tag-detail",
        match: (path) => {
          const m = path.match(TAG_DETAIL_RE);
          if (!m?.[1]) return null;
          try {
            return {
              slug: decodeURIComponent(m[1]),
              ...(m[2] ? { page: m[2] } : {}),
            };
          } catch {
            return null;
          }
        },
        async load(matchCtx, params) {
          const tagSlug = params.slug!;
          const page = parseTagPage(params.page, matchCtx.url.searchParams.get("page"));
          if (page === null) return null;
          const siteHint = (matchCtx.siteHint ?? matchCtx.preloadedSite) as
            | { pageSize?: number }
            | undefined;
          const pageSize = Math.max(1, siteHint?.pageSize ?? 10);
          const fallbackContributors = [
            tagsEntriesContributor,
            ...(ssrMedia
              ? [
                  {
                    async afterBatch(
                      session: unknown,
                      batchCtx: { mediaUrls: readonly string[] },
                      state: Record<string, unknown>,
                    ) {
                      state.variantsByUrl = await ssrMedia.fetchVariants(
                        session,
                        batchCtx.mediaUrls,
                      );
                    },
                  },
                ]
              : []),
          ];
          const contributors = matchCtx.getBatchContributors
            ? matchCtx.getBatchContributors("entries")
            : fallbackContributors;
          const readDeps = getActiveReadTraceDeps(matchCtx.db);
          const coarse = ["tags:list", "entry_tags:list"].filter((tag) => !readDeps?.has(tag));
          const hadEntriesList = readDeps?.has("entries:list") ?? false;
          const batch = await fetchPublishedEntriesBatchFast(matchCtx.db as unknown as D1Database, {
            type: "post",
            tagSlug,
            preloadedSite: matchCtx.preloadedSite as never,
            pagination: {
              limit: pageSize,
              offset: (page - 1) * pageSize,
              ...(matchCtx.locale ? { locale: matchCtx.locale as SupportedLocale } : {}),
            },
            contributors: contributors as never,
          });
          if (!batch.tag) return null;
          const effectiveLocale = (matchCtx.locale ??
            batch.site.i18n.defaultLocale) as SupportedLocale;
          const { items: entries, total } = batch.mapEntries(effectiveLocale);
          if (readDeps) {
            readDeps.add(`tag:${batch.tag.id}`);
            for (const tag of coarse) readDeps.delete(tag);
            for (const entry of entries) {
              readDeps.add(`entry:${entry.id}`);
              for (const tag of entry.tags) readDeps.add(`tag:${tag.id}`);
            }
            if (!hadEntriesList && total <= pageSize) {
              readDeps.delete("entries:list");
            }
          }
          return {
            data: { entries, total, tagSlug, tagName: batch.tag.name, page, pageSize },
            site: batch.site as unknown as Record<string, unknown>,
          };
        },
        needsEnhancer(data, site) {
          const d = data as { entries: EntrySummaryDTO[] };
          return entriesNeedBlurHashEnhancer(d.entries, site);
        },
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const d = data as {
            entries: EntrySummaryDTO[];
            total: number;
            tagSlug: string;
            tagName: string;
            page: number;
            pageSize: number;
          };
          const { entries, total } = d;
          const totalPages = Math.max(1, Math.ceil(total / Math.max(1, d.pageSize)));
          if (t.pages.TagDetail) {
            return t.pages.TagDetail({
              model: {
                site: s,
                tagSlug: d.tagSlug,
                tagName: d.tagName,
                entries,
                total,
                page: d.page,
                pageSize: d.pageSize,
              },
              slots: slots as never,
              render: render as never,
            });
          }
          return renderTagDetailFallback({
            tagSlug: d.tagSlug,
            tagName: d.tagName,
            entries,
            page: d.page,
            totalPages,
            theme: t,
            site: s,
            slots,
            render,
          });
        },
      }),
    );
  },
});
