import type { SearchResponseDTO } from "@openrin/blog-core/contracts";
import type { SupportedLocale } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import type { ServerEnv } from "@openrin/server";
import { rateLimit } from "@openrin/server/rate-limit";
import { parseOptionalPagination } from "@openrin/server/utils";
import { MAX_SEARCH_QUERY_LENGTH, sanitizeFtsQuery, searchEntriesFast } from "./fast-search.ts";

export { sanitizeFtsQuery };

export function createSearchRoutes() {
  const app = new Router<ServerEnv>();

  app.get("/", rateLimit({ scope: "search:query", limit: 60, windowSec: 60 }), async (c) => {
    const rawQuery = (c.req.query("q") ?? "").trim().slice(0, MAX_SEARCH_QUERY_LENGTH);
    if (!rawQuery) {
      const empty: SearchResponseDTO = { query: "", items: [], total: 0 };
      return c.json(empty);
    }

    const pagination = parseOptionalPagination(c, { defaultLimit: 20, maxLimit: 50 });
    const sqlLimit = pagination
      ? Math.min(200, Math.max(30, (pagination.offset + pagination.limit) * 3))
      : 30;

    const explicitLocale = (normalizeLocaleTag(c.req.query("locale")) ?? undefined) as
      | SupportedLocale
      | undefined;

    const allItems = await searchEntriesFast(
      c.get("rawDb"),
      rawQuery,
      explicitLocale,
      pagination?.limit ?? 20,
      { preferLocale: true, sqlLimit },
    );

    const total = allItems.length;
    const items = pagination
      ? allItems.slice(pagination.offset, pagination.offset + pagination.limit)
      : allItems;

    const payload: SearchResponseDTO = { query: rawQuery, items, total };
    return c.json(payload);
  });

  return app;
}
