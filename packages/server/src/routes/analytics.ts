import type { AnalyticsOverviewDTO } from "@openrin/contracts";
import { estimateHllCount } from "@openrin/core";
import type { ServerEnv } from "../env.ts";
import { requirePermission } from "../middleware/auth.ts";
import { Router } from "../router.ts";

export { createPublicAnalyticsRoutes } from "./analytics-public.ts";

interface OverviewCountsRow {
  total_entries: number;
  published_entries: number;
  total_pv: number;
  pending_comments: number;
  pending_friends: number;
}

interface TopEntryRow {
  entry_id: number;
  slug: string;
  pv: number;
  hll_data: string;
  title: string;
}

export function createAdminAnalyticsRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));

  app.get("/overview", async (c) => {
    const db = c.get("db");
    const [countsRes, topRes] = await db.batch([
      db.prepare(
        "SELECT " +
          "(SELECT COUNT(*) FROM entries) AS total_entries, " +
          "(SELECT COUNT(*) FROM entries WHERE status = 'published') AS published_entries, " +
          "(SELECT COALESCE(SUM(pv), 0) FROM entry_stats) AS total_pv, " +
          "(SELECT COUNT(*) FROM comments WHERE status = 'pending') AS pending_comments, " +
          "(SELECT COUNT(*) FROM friends WHERE status = 'pending') AS pending_friends",
      ),
      db.prepare(
        "SELECT s.entry_id, e.slug, s.pv, s.hll_data, " +
          "COALESCE((SELECT t.title FROM entry_translations t WHERE t.entry_id = s.entry_id ORDER BY t.sort_order ASC, t.id ASC LIMIT 1), e.slug) AS title " +
          "FROM entry_stats s INNER JOIN entries e ON s.entry_id = e.id ORDER BY s.pv DESC LIMIT 10",
      ),
    ]);

    const counts = (countsRes?.results?.[0] ?? {}) as Partial<OverviewCountsRow>;
    const topRows = (topRes?.results ?? []) as TopEntryRow[];

    const overview: AnalyticsOverviewDTO = {
      totalPv: Number(counts.total_pv ?? 0),
      totalEntries: Number(counts.total_entries ?? 0),
      publishedEntries: Number(counts.published_entries ?? 0),
      pendingComments: Number(counts.pending_comments ?? 0),
      pendingFriends: Number(counts.pending_friends ?? 0),
      topEntries: topRows.map((r) => ({
        entryId: r.entry_id,
        slug: r.slug,
        title: r.title,
        pv: Number(r.pv ?? 0),
        uv: estimateHllCount(r.hll_data ?? ""),
      })),
    };

    return c.json(overview);
  });

  return app;
}
