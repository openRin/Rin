import type {
  EntryType,
  SiteBootstrapResponse,
  SupportedLocale,
  ThemeMetadata,
} from "@openrin/contracts";
import {
  fetchEntryPageFast,
  fetchPublishedEntriesBatchFast,
  fetchSiteContextFast,
} from "@openrin/core";
import { normalizeLocaleTag } from "@openrin/i18n";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { Router } from "../router.ts";

export function createPublicRoutes(themes: readonly ThemeMetadata[] = []) {
  const app = new Router<ServerEnv>();
  const themeSig = themes.map((t) => `${t.id}@${t.version}`).join(",");

  app.get("/site", async (c) => {
    const site = await fetchSiteContextFast(c.get("rawDb"));
    const etag = `W/"site-e${site.cacheEpoch}-${site.initialized ? 1 : 0}-${themeSig}"`;
    c.header("ETag", etag);
    if (c.req.header("If-None-Match") === etag) {
      return c.body(null, 304);
    }
    const payload: SiteBootstrapResponse = {
      site,
      themes: [...themes],
    };
    if (site.initialized) {
      c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    } else {
      c.header("Cache-Control", "no-store");
    }
    return c.json(payload);
  });

  app.get("/entries", async (c) => {
    const rawDb = c.get("rawDb");
    const typeParam = c.req.query("type");
    const type: EntryType = typeParam === "page" ? "page" : "post";
    const limitParam = Number.parseInt(c.req.query("limit") ?? "", 10);
    const offset = Math.max(0, Number.parseInt(c.req.query("offset") ?? "", 10) || 0);
    const tagSlug = c.req.query("tag")?.trim() || undefined;

    const batch = await fetchPublishedEntriesBatchFast(rawDb, { type, tagSlug });
    const locale = normalizeLocaleTag(c.req.query("locale")) ?? batch.site.i18n.defaultLocale;
    const limit = Math.min(
      50,
      Math.max(1, Number.isFinite(limitParam) && limitParam > 0 ? limitParam : batch.site.pageSize),
    );
    const all = batch.mapEntries(locale);
    const result = {
      items: all.items.slice(offset, offset + limit),
      total: all.total,
    };

    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json(result);
  });

  app.get("/entries/:slug", async (c) => {
    const slug = c.req.param("slug");
    const batch = await fetchEntryPageFast(c.get("rawDb"), slug);
    const locale = normalizeLocaleTag(c.req.query("locale")) ?? batch.site.i18n.defaultLocale;
    const built = batch.buildEntry(locale);
    if (!built) {
      throw new AppError("NOT_FOUND", 404, "entries.slugNotFound", { params: { slug } });
    }
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json(built.entry);
  });

  app.get("/tags", async (c) => {
    const batch = await fetchPublishedEntriesBatchFast(c.get("rawDb"), { type: "post" });
    const locale = normalizeLocaleTag(c.req.query("locale")) ?? batch.site.i18n.defaultLocale;
    const items = batch.buildTagCounts(locale as SupportedLocale);
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json({ items });
  });

  return app;
}
