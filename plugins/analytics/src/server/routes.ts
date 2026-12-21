import type { AnalyticsOverviewDTO, EntryStatus, EntryType } from "@openrin/blog-core/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { estimateHllCount } from "./hll.ts";

interface OverviewCountsRow {
  total_entries: number;
  published_entries: number;
  total_pv: number;
}

interface TopEntryRow {
  entry_id: number;
  slug: string;
  type: string;
  status: string;
  pv: number;
  hll_data: string;
  title: string;
}

export function createAdminAnalyticsRoutes() {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("analytics:view"));

  app.get("/overview", async (c) => {
    const db = c.get("db");
    const statements: D1PreparedStatement[] = [
      db.prepare(
        "SELECT COUNT(*) AS total_entries, " +
          "COALESCE(SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END), 0) AS published_entries, " +
          "(SELECT COALESCE(SUM(pv), 0) FROM entry_stats) AS total_pv " +
          "FROM entries",
      ),
      db.prepare(
        "SELECT s.entry_id, e.slug, e.type, e.status, s.pv, s.hll_data, " +
          "COALESCE((SELECT t.title FROM entry_translations t WHERE t.entry_id = s.entry_id ORDER BY t.sort_order ASC, t.id ASC LIMIT 1), e.slug) AS title " +
          "FROM entry_stats s INNER JOIN entries e ON s.entry_id = e.id ORDER BY s.pv DESC LIMIT 10",
      ),
    ];

    const applyResults: Array<
      (results: ReadonlyArray<{ results?: unknown[] }>, offset: number) => Record<string, number>
    > = [];

    const host = c.get("pluginHost");
    if (host) {
      await host.kernel.events.serial("analytics:overview-batch", {
        db: db as never,
        statements: statements as never[],
        applyResults,
      });
    }

    const batchResults = await db.batch(statements);
    const counts = (batchResults[0]?.results?.[0] ?? {}) as Partial<OverviewCountsRow>;
    const topRows = (batchResults[1]?.results ?? []) as TopEntryRow[];

    const overview: AnalyticsOverviewDTO = {
      totalPv: Number(counts.total_pv ?? 0),
      totalEntries: Number(counts.total_entries ?? 0),
      publishedEntries: Number(counts.published_entries ?? 0),
      pendingComments: 0,
      pendingFriends: 0,
      topEntries: topRows.map((r) => ({
        entryId: r.entry_id,
        slug: r.slug,
        type: r.type as EntryType,
        status: r.status as EntryStatus,
        title: r.title,
        pv: Number(r.pv ?? 0),
        uv: estimateHllCount(r.hll_data ?? ""),
      })),
    };

    let offset = 2;
    for (const apply of applyResults) {
      const patch = apply(batchResults, offset) as Record<string, number> & { consumed?: number };
      if (typeof patch.pendingComments === "number") {
        overview.pendingComments = patch.pendingComments;
      }
      if (typeof patch.pendingFriends === "number") {
        overview.pendingFriends = patch.pendingFriends;
      }
      offset += typeof patch.consumed === "number" ? patch.consumed : 1;
    }

    return c.json(overview);
  });

  return app;
}
