import type { FastBatchContributor } from "@openrin/blog-core";
import { fetchPublishedEntriesBatchFast } from "@openrin/blog-core";
import { Router } from "@openrin/contracts/router";
import { normalizeLocaleTag } from "@openrin/i18n/routing";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { getCategoryAncestors, getCategoryDescendantIds } from "../lib/tree.ts";
import { categoriesEntriesContributor } from "./contributors.ts";
import { findCategoryNodeBySlug, loadPublicCategoriesTree } from "./queries.ts";

export function createPublicCategoriesRoutes(): Router<ServerEnv> {
  const app = new Router<ServerEnv>();

  app.get("/", async (c) => {
    const rawDb = c.get("rawDb");
    const explicitLocale = normalizeLocaleTag(c.req.query("locale"));
    const { flat, tree } = await loadPublicCategoriesTree(rawDb, explicitLocale);
    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json({ items: flat, tree });
  });

  app.get("/:slug", async (c) => {
    const rawDb = c.get("rawDb");
    let slug: string;
    try {
      slug = decodeURIComponent(c.req.param("slug"));
    } catch {
      throw new AppError("NOT_FOUND", 404, "categories.notFound");
    }

    const explicitLocale = normalizeLocaleTag(c.req.query("locale")) ?? undefined;
    const { flat, tree } = await loadPublicCategoriesTree(rawDb, explicitLocale);
    const matchedNode = findCategoryNodeBySlug(tree, slug);
    if (!matchedNode) {
      throw new AppError("NOT_FOUND", 404, "categories.notFound");
    }

    const ancestors = getCategoryAncestors(flat, matchedNode.id);
    const children = matchedNode.children ?? [];
    const descendantIds = getCategoryDescendantIds(flat, matchedNode.id);

    const limitParam = Number.parseInt(c.req.query("limit") ?? c.req.query("pageSize") ?? "", 10);
    const limit =
      Number.isFinite(limitParam) && limitParam > 0 ? Math.min(50, Math.max(1, limitParam)) : 20;
    const pageParam = Number.parseInt(c.req.query("page") ?? "", 10);
    const offsetParam = Number.parseInt(c.req.query("offset") ?? "", 10);
    const offset = Number.isFinite(offsetParam)
      ? Math.max(0, offsetParam)
      : Number.isFinite(pageParam) && pageParam > 1
        ? (pageParam - 1) * limit
        : 0;

    const host = c.get("pluginHost");
    const hostContributors = host
      ? ((await host.kernel.events.waterfall(
          "public:entries-contributors",
          [],
        )) as FastBatchContributor[])
      : [];
    const contributors = hostContributors.includes(categoriesEntriesContributor)
      ? hostContributors
      : [...hostContributors, categoriesEntriesContributor];

    const batch = await fetchPublishedEntriesBatchFast(rawDb, {
      type: "post",
      categoryIds: descendantIds,
      contributors,
      pagination: {
        limit,
        offset,
        ...(explicitLocale ? { locale: explicitLocale } : {}),
      },
    });
    const locale = explicitLocale ?? batch.site.i18n.defaultLocale;
    const { items, total } = batch.mapEntries(locale);

    c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
    return c.json({
      category: {
        id: matchedNode.id,
        slug: matchedNode.slug,
        name: matchedNode.name,
        description: matchedNode.description,
        parentId: matchedNode.parentId,
        sortOrder: matchedNode.sortOrder,
        postCount: matchedNode.postCount,
      },
      ancestors,
      children,
      items,
      total,
    });
  });

  return app;
}
