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
  type I18nSettings,
  type InferOutput,
  type MediaVariantsLookup,
  rewriteResponsiveImagesInHtml,
  type TocItem,
} from "@openrin/contracts";
import { Router, type RouterContext } from "@openrin/contracts/router";
import { DEFAULT_I18N_SETTINGS, SETTING_KEYS } from "@openrin/core";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import type { ServerEnv } from "@openrin/server";
import { setCacheScope, skipD1Bookmark } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { checkRateLimit } from "@openrin/server/rate-limit";
import { verifyEntryPassword } from "./entry-password.ts";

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

    const host = c.get("pluginHost");
    const contributors = host
      ? ((await host.kernel.events.waterfall(
          "public:entries-contributors",
          [],
        )) as FastBatchContributor[])
      : [];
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
        return isNumericLookup
          ? session
              .prepare(
                `SELECT e.id, e.slug, e.author_id${pwCol} FROM entries e WHERE (e.slug = ? OR e.id = ?) AND ${PUBLIC_ENTRY_VIEWABLE_SQL} ORDER BY CASE WHEN e.slug = ? THEN 0 ELSE 1 END LIMIT 1`,
              )
              .bind(slug, numericId, slug)
              .first<UnlockEntryRow>()
          : session
              .prepare(
                `SELECT e.id, e.slug, e.author_id${pwCol} FROM entries e WHERE e.slug = ? AND ${PUBLIC_ENTRY_VIEWABLE_SQL} LIMIT 1`,
              )
              .bind(slug)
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

      const [settingsRes, trRes] = await session.batch([
        session
          .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
          .bind(SETTING_KEYS.I18N_CONFIG, SETTING_KEYS.SITE_BLURHASH_ENABLED),
        session
          .prepare(
            "SELECT locale, summary, ai_summary, rendered_html, toc_json, features_json FROM entry_translations WHERE entry_id = ? ORDER BY sort_order ASC, id ASC",
          )
          .bind(entryRow.id),
      ]);

      const trRows = (trRes?.results ?? []) as UnlockTranslationRow[];
      if (trRows.length === 0) {
        throw new AppError("NOT_FOUND", 404, "entries.slugNotFound", { params: { slug } });
      }

      const settingRows = (settingsRes?.results ?? []) as Array<{
        key?: string;
        value_json?: string;
      }>;
      const rawI18n = settingRows.find((r) => r.key === SETTING_KEYS.I18N_CONFIG)?.value_json;
      const rawBlurhashEnabled = settingRows.find(
        (r) => r.key === SETTING_KEYS.SITE_BLURHASH_ENABLED,
      )?.value_json;
      const blurhashEnabled = safeJson<unknown>(rawBlurhashEnabled ?? null, true) !== false;
      const i18n = safeJson<I18nSettings>(rawI18n ?? null, DEFAULT_I18N_SETTINGS);
      const requestedLocale =
        normalizeLocaleTag(c.req.query("locale")) ?? i18n.defaultLocale ?? "zh-CN";
      const chosen = trRows.find((t) => t.locale === requestedLocale) ?? trRows[0]!;

      const host = c.get("pluginHost");
      const contributors = host
        ? ((await host.kernel.events.waterfall(
            "public:entry-contributors",
            [],
          )) as FastBatchContributor[])
        : [];
      const batchState: FastBatchState = { extras: {} };
      const mediaUrls = chosen.rendered_html ? extractImageUrlsFromHtml(chosen.rendered_html) : [];
      if (mediaUrls.length > 0) {
        for (const contrib of contributors) {
          if (contrib.afterBatch) {
            await contrib.afterBatch(session, { mediaUrls }, batchState);
          }
        }
      }
      const variantsByUrl: MediaVariantsLookup = batchState.variantsByUrl ?? new Map();

      const payload: UnlockEntryResponseDTO = {
        ok: true,
        renderedHtml: rewriteResponsiveImagesInHtml(chosen.rendered_html, "lg", variantsByUrl, {
          blurhashLookup: batchState.blurhashByUrl,
          blurhashEnabled,
        }),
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
    const host = c.get("pluginHost");
    const contributors = host
      ? ((await host.kernel.events.waterfall(
          "public:entry-contributors",
          [],
        )) as FastBatchContributor[])
      : [];
    const batch = await fetchEntryPageFast(c.get("rawDb"), slug, undefined, {
      contributors,
    });
    const locale = normalizeLocaleTag(c.req.query("locale")) ?? batch.site.i18n.defaultLocale;
    const built = batch.buildEntry(locale);
    if (!built) {
      throw new AppError("NOT_FOUND", 404, "entries.slugNotFound", { params: { slug } });
    }
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json(built.entry);
  });

  return app;
}
