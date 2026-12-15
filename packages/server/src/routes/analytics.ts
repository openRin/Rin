import type { AnalyticsOverviewDTO } from "@rin/contracts";
import { estimateHllCount } from "@rin/core";
import { comments, entries, entryStats, entryTranslations, friends } from "@rin/db";
import { asc, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { requirePermission } from "../middleware/auth.ts";

export { createPublicAnalyticsRoutes } from "./analytics-public.ts";

export function createAdminAnalyticsRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requirePermission("site:manage"));

  app.get("/overview", async (c) => {
    const db = c.get("db");

    const [
      totalEntriesRow,
      publishedEntriesRow,
      totalPvRow,
      pendingCommentsRow,
      pendingFriendsRow,
      topStatsRows,
      translationRows,
    ] = await Promise.all([
      db.select({ count: sql<number>`count(*)` }).from(entries),
      db
        .select({ count: sql<number>`count(*)` })
        .from(entries)
        .where(eq(entries.status, "published")),
      db.select({ sumPv: sql<number>`coalesce(sum(${entryStats.pv}), 0)` }).from(entryStats),
      db
        .select({ count: sql<number>`count(*)` })
        .from(comments)
        .where(eq(comments.status, "pending")),
      db
        .select({ count: sql<number>`count(*)` })
        .from(friends)
        .where(eq(friends.status, "pending")),
      db
        .select({
          entryId: entryStats.entryId,
          pv: entryStats.pv,
          hllData: entryStats.hllData,
          slug: entries.slug,
        })
        .from(entryStats)
        .innerJoin(entries, eq(entryStats.entryId, entries.id))
        .orderBy(desc(entryStats.pv))
        .limit(10),
      db
        .select({ entryId: entryTranslations.entryId, title: entryTranslations.title })
        .from(entryTranslations)
        .orderBy(asc(entryTranslations.sortOrder), asc(entryTranslations.id)),
    ]);

    const titleMap = new Map<number, string>();
    for (const tr of translationRows) {
      if (!titleMap.has(tr.entryId)) {
        titleMap.set(tr.entryId, tr.title);
      }
    }

    const overview: AnalyticsOverviewDTO = {
      totalPv: Number(totalPvRow[0]?.sumPv ?? 0),
      totalEntries: Number(totalEntriesRow[0]?.count ?? 0),
      publishedEntries: Number(publishedEntriesRow[0]?.count ?? 0),
      pendingComments: Number(pendingCommentsRow[0]?.count ?? 0),
      pendingFriends: Number(pendingFriendsRow[0]?.count ?? 0),
      topEntries: topStatsRows.map((r) => ({
        entryId: r.entryId,
        slug: r.slug,
        title: titleMap.get(r.entryId) ?? r.slug,
        pv: r.pv,
        uv: estimateHllCount(r.hllData),
      })),
    };

    return c.json(overview);
  });

  return app;
}
