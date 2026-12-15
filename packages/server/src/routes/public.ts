import type {
  EntryType,
  SiteBootstrapResponse,
  SupportedLocale,
  ThemeMetadata,
} from "@rin/contracts";
import { DirectDataProvider, getReadSession } from "@rin/core";
import { createDb } from "@rin/db";
import { normalizeLocaleTag } from "@rin/i18n";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";

function createReadProvider(d1: D1Database): DirectDataProvider {
  return new DirectDataProvider(createDb(getReadSession(d1) as unknown as D1Database));
}

export function createPublicRoutes(themes: readonly ThemeMetadata[] = []) {
  const app = new Hono<ServerEnv>();

  app.get("/site", async (c) => {
    const provider = createReadProvider(c.get("rawDb"));
    const site = await provider.getSiteContext();
    const etag = `W/"site-e${site.cacheEpoch}-${site.initialized ? 1 : 0}"`;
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
    const provider = createReadProvider(c.get("rawDb"));
    const site = await provider.getSiteContext();

    const localeParam = normalizeLocaleTag(c.req.query("locale"));
    const locale: SupportedLocale = localeParam ?? site.i18n.defaultLocale;
    const typeParam = c.req.query("type");
    const type: EntryType = typeParam === "page" ? "page" : "post";
    const limit = Math.min(
      50,
      Math.max(1, Number.parseInt(c.req.query("limit") ?? "", 10) || site.pageSize),
    );
    const offset = Math.max(0, Number.parseInt(c.req.query("offset") ?? "", 10) || 0);
    const tagSlug = c.req.query("tag")?.trim() || undefined;

    const result = await provider.listPublishedEntries(
      { locale, type, limit, offset, tagSlug },
      site,
    );
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json(result);
  });

  app.get("/entries/:slug", async (c) => {
    const provider = createReadProvider(c.get("rawDb"));
    const site = await provider.getSiteContext();

    const slug = c.req.param("slug");
    const locale = normalizeLocaleTag(c.req.query("locale")) ?? site.i18n.defaultLocale;
    const entry = await provider.getEntryBySlug(slug, locale, site);
    if (!entry) {
      throw new AppError("NOT_FOUND", 404, "entries.slugNotFound", { params: { slug } });
    }
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json(entry);
  });

  app.get("/tags", async (c) => {
    const provider = createReadProvider(c.get("rawDb"));
    const items = await provider.listTags();
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json({ items });
  });

  return app;
}
