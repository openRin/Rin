import {
  canManageEntry,
  extractImageUrlsFromHtml,
  type FastBatchContributor,
  type FastBatchState,
  fetchEntryPageFast,
  fetchPublishedEntriesBatchFast,
  getReadSession,
  isMissingPasswordColumnError,
  PUBLIC_ENTRY_VIEWABLE_SQL,
  safeJson,
} from "@openrin/blog-core";
import {
  type EntryType,
  type UnlockEntryResponseDTO,
  UnlockEntrySchema,
} from "@openrin/blog-core/contracts";
import {
  type EntryFeatures,
  type InferOutput,
  type MediaVariantsLookup,
  rewriteResponsiveImagesInHtml,
  type TocItem,
} from "@openrin/contracts";
import { Router, type RouterContext } from "@openrin/contracts/router";
import { DEFAULT_I18N_SETTINGS, SETTING_KEYS } from "@openrin/core";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import { replaceProseEmbedPlaceholders } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { setCacheScope, skipD1Bookmark } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { checkRateLimit } from "@openrin/server/rate-limit";
import { verifyEntryPassword } from "./entry-password.ts";
import { buildContentEtag, matchesIfNoneMatch } from "./http-etag.ts";

const DEFAULT_FEATURES: EntryFeatures = {
  hasCode: false,
  hasMath: false,
  hasMermaid: false,
  hasImages: false,
};

interface UnlockEntryRow {
  id: number;
  slug: string;
  author_id: number;
  password_hash?: string | null;
}

interface UnlockTranslationRow {
  locale: string;
  summary: string;
  ai_summary: string | null;
  rendered_html: string;
  toc_json: string | null;
  features_json: string | null;
}

function resolveClientIp(c: RouterContext<ServerEnv>): string {
  const cfIp = c.req.header("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp.slice(0, 64);
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded.slice(0, 64);
  return "anon";
}

async function getContributors(
  host: ServerEnv["Variables"]["pluginHost"],
  event: "public:entries-contributors" | "public:entry-contributors",
): Promise<FastBatchContributor[]> {
  return host ? ((await host.kernel.events.waterfall(event, [])) as FastBatchContributor[]) : [];
}

export function createPublicEntriesRoutes(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    const rawDb = c.get("rawDb");
    const typeParam = c.req.query("type");
    const type: EntryType = typeParam === "page" ? "page" : "post";
    const limitParam = Number.parseInt(c.req.query("limit") ?? "", 10);
    const offset = Math.max(0, Number.parseInt(c.req.query("offset") ?? "", 10) || 0);
    const tagSlug = c.req.query("tag")?.trim() || undefined;

    const requestedLimit =
      Number.isFinite(limitParam) && limitParam > 0 ? Math.min(50, Math.max(1, limitParam)) : 20;
    const requestedLocale = normalizeLocaleTag(c.req.query("locale")) ?? undefined;

    const contributors = await getContributors(c.get("pluginHost"), "public:entries-contributors");
    const batch = await fetchPublishedEntriesBatchFast(rawDb, {
      type,
      tagSlug,
      contributors,
      pagination: {
        limit: requestedLimit,
        offset,
        ...(requestedLocale ? { locale: requestedLocale } : {}),
      },
    });
    const locale = requestedLocale ?? batch.site.i18n.defaultLocale;
    const result = batch.mapEntries(locale);

    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json(result);
  });

  app.post(
    "/:slug/unlock",
    validateJson(UnlockEntrySchema, "entries.invalidUnlockPayload"),
    async (c) => {
      const slug = c.req.param("slug");
      const input = c.req.valid<InferOutput<typeof UnlockEntrySchema>>("json");
      const session = getReadSession(c.get("rawDb"));
      const numericId = /^[1-9]\d*$/.test(slug) ? Number(slug) : null;
      const isNumericLookup = numericId !== null && Number.isSafeInteger(numericId);

      const loadEntry = (includePasswordCol: boolean) => {
        const pwCol = includePasswordCol ? ", e.password_hash" : "";
        const whereSql = isNumericLookup
          ? `(e.slug = ? OR e.id = ?) AND ${PUBLIC_ENTRY_VIEWABLE_SQL} ORDER BY CASE WHEN e.slug = ? THEN 0 ELSE 1 END`
          : `e.slug = ? AND ${PUBLIC_ENTRY_VIEWABLE_SQL}`;
        const bindArgs = isNumericLookup ? [slug, numericId, slug] : [slug];
        return session
          .prepare(
            `SELECT e.id, e.slug, e.author_id${pwCol} FROM entries e WHERE ${whereSql} LIMIT 1`,
          )
          .bind(...bindArgs)
          .first<UnlockEntryRow>();
      };

      let entryRow: UnlockEntryRow | null;
      try {
        entryRow = await loadEntry(true);
      } catch (err) {
        if (!isMissingPasswordColumnError(err)) throw err;
        entryRow = await loadEntry(false);
      }

      if (!entryRow) {
        throw new AppError("NOT_FOUND", 404, "entries.slugNotFound", { params: { slug } });
      }

      const user = c.get("user");
      const canAutoUnlock = Boolean(
        user &&
          canManageEntry(user, entryRow.author_id) &&
          (input.autoUnlock === true || !input.password),
      );

      if (entryRow.password_hash && !canAutoUnlock) {
        const rl = await checkRateLimit(c.env, {
          scope: "entries:unlock",
          key: `${resolveClientIp(c)}:${entryRow.slug}`,
          limit: 10,
          windowSec: 60,
        });
        c.header("X-Rin-RateLimit-Backend", rl.backend);
        if (!rl.allowed) {
          c.header("Retry-After", String(rl.retryAfterSec));
          throw new AppError("RATE_LIMITED", 429, "common.rateLimited");
        }
        const provided = input.password ?? "";
        const valid = provided
          ? await verifyEntryPassword(provided, entryRow.password_hash)
          : false;
        if (!valid) {
          throw new AppError("FORBIDDEN", 403, "entries.invalidPassword");
        }
      }

      const explicitLocale = normalizeLocaleTag(c.req.query("locale"));
      const trQuery = explicitLocale
        ? session
            .prepare(
              "SELECT locale, summary, ai_summary, rendered_html, toc_json, features_json FROM entry_translations WHERE entry_id = ? AND (locale = ? OR id = (SELECT id FROM entry_translations WHERE entry_id = ? ORDER BY sort_order ASC, id ASC LIMIT 1)) ORDER BY CASE WHEN locale = ? THEN 0 ELSE 1 END, sort_order ASC, id ASC LIMIT 1",
            )
            .bind(entryRow.id, explicitLocale, entryRow.id, explicitLocale)
        : session
            .prepare(
              "SELECT locale, summary, ai_summary, rendered_html, toc_json, features_json FROM entry_translations WHERE entry_id = ? ORDER BY CASE WHEN locale = COALESCE(json_extract((SELECT value_json FROM site_settings WHERE key = ? LIMIT 1), '$.defaultLocale'), ?) THEN 0 ELSE 1 END, sort_order ASC, id ASC LIMIT 1",
            )
            .bind(entryRow.id, SETTING_KEYS.I18N_CONFIG, DEFAULT_I18N_SETTINGS.defaultLocale);

      const [settingsRes, trRes] = await session.batch([
        session
          .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
          .bind(SETTING_KEYS.SITE_BLURHASH_ENABLED),
        trQuery,
      ]);

      const trRows = (trRes?.results ?? []) as UnlockTranslationRow[];
      if (trRows.length === 0) {
        throw new AppError("NOT_FOUND", 404, "entries.slugNotFound", { params: { slug } });
      }

      const rawBlurhashEnabled = (settingsRes?.results?.[0] as { value_json?: string } | undefined)
        ?.value_json;
      const blurhashEnabled = safeJson<unknown>(rawBlurhashEnabled ?? null, true) !== false;
      const chosen = trRows[0]!;

      const contributors = await getContributors(c.get("pluginHost"), "public:entry-contributors");
      const batchState: FastBatchState = { extras: {} };
      const mediaUrls = chosen.rendered_html ? extractImageUrlsFromHtml(chosen.rendered_html) : [];
      if (mediaUrls.length > 0) {
        const afterPromises: Promise<void>[] = [];
        for (const contrib of contributors) {
          if (contrib.afterBatch) {
            afterPromises.push(contrib.afterBatch(session, { mediaUrls }, batchState));
          }
        }
        if (afterPromises.length > 0) {
          await Promise.all(afterPromises);
        }
      }
      const variantsByUrl: MediaVariantsLookup = batchState.variantsByUrl ?? new Map();

      let unlockedHtml = rewriteResponsiveImagesInHtml(chosen.rendered_html, "lg", variantsByUrl, {
        blurhashLookup: batchState.blurhashByUrl,
        blurhashEnabled,
      });
      if (unlockedHtml.includes("data-rin-embed=")) {
        const resolver = c.get("pluginHost")?.kernel.service("proseEmbedResolver" as never) as
          | ((input: {
              env: ServerEnv["Bindings"];
              db: D1Database;
              html: string;
              entry: Record<string, unknown>;
              locale: string;
            }) => Promise<string>)
          | undefined;
        unlockedHtml = resolver
          ? await resolver({
              env: c.env,
              db: c.get("rawDb"),
              html: unlockedHtml,
              entry: { id: entryRow.id, slug: entryRow.slug },
              locale: chosen.locale,
            })
          : replaceProseEmbedPlaceholders(unlockedHtml, () => "");
      }

      const payload: UnlockEntryResponseDTO = {
        ok: true,
        renderedHtml: unlockedHtml,
        toc: safeJson<TocItem[]>(chosen.toc_json, []),
        features: safeJson<EntryFeatures>(chosen.features_json, DEFAULT_FEATURES),
        summary: chosen.summary,
        aiSummary: chosen.ai_summary ?? null,
      };

      c.header("Cache-Control", "private, no-store");
      c.header("Vary", "Cookie, Authorization");
      setCacheScope(c, "none");
      skipD1Bookmark(c);
      return c.json(payload);
    },
  );

  app.get("/:slug", async (c) => {
    const slug = c.req.param("slug");
    const explicitLocale = normalizeLocaleTag(c.req.query("locale")) ?? undefined;
    const contributors = await getContributors(c.get("pluginHost"), "public:entry-contributors");
    const batch = await fetchEntryPageFast(c.get("rawDb"), slug, undefined, {
      contributors,
      ...(explicitLocale ? { locale: explicitLocale } : {}),
    });
    const locale = explicitLocale ?? batch.site.i18n.defaultLocale;
    const built = batch.buildEntry(locale);
    if (!built) {
      throw new AppError("NOT_FOUND", 404, "entries.slugNotFound", { params: { slug } });
    }
    const body = JSON.stringify(built.entry);
    const etag = await buildContentEtag(body);
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    c.header("ETag", etag);
    if (matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }
    return c.body(body, 200, { "Content-Type": "application/json; charset=UTF-8" });
  });

  return app;
}
