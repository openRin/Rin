import type {
  AnalyticsRecentEventDTO,
  AnalyticsRecentEventsResponseDTO,
} from "@openrin/blog-core/contracts";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket } from "@openrin/server/bindings";
import { isMissingTableError, parseCompactionStateJson } from "../core/compactor-stats.ts";
import { METRIC } from "../core/constants.ts";
import { decodeRecentRingJson, prepareReadRecentRingStatement } from "../core/recent-ring.ts";
import { normalizeRefererKey, sanitizeRefererUrl } from "../core/referer.ts";
import { readUncompactedSpooledEvents, type SpooledAnalyticsEvent } from "../core/spool.ts";
import { extractSlugFromPath, resolvePageTitles } from "./query-chart.ts";

interface RecentEventRow {
  id: number;
  ts: number;
  metric: number;
  path: string;
  region: string;
  ip: string;
  referer: string;
}

function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

export async function queryRecentAnalyticsEvents(
  db: D1Database,
  params: {
    limit: number;
    beforeId?: number;
    metric: "all" | "visit" | "comment";
    search?: string;
    siteOrigin?: string;
    env?: RinEnv;
  },
): Promise<AnalyticsRecentEventsResponseDTO> {
  const limit = Math.max(1, Math.min(100, Math.floor(params.limit || 50)));
  const conditions: string[] = [];
  const binds: Array<number | string> = [];

  if (params.beforeId !== undefined && Number.isFinite(params.beforeId) && params.beforeId > 0) {
    conditions.push("id < ?");
    binds.push(Math.floor(params.beforeId));
  }
  if (params.metric === "visit") {
    conditions.push("metric = ?");
    binds.push(METRIC.VISIT);
  } else if (params.metric === "comment") {
    conditions.push("metric = ?");
    binds.push(METRIC.COMMENT);
  }
  const trimmedSearch = params.search?.trim() ?? "";
  if (trimmedSearch) {
    const pattern = `%${escapeLikePattern(trimmedSearch)}%`;
    conditions.push(
      "(path LIKE ? ESCAPE '\\' OR referer LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\' OR region LIKE ? ESCAPE '\\')",
    );
    binds.push(pattern, pattern, pattern, pattern);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const listSql =
    `SELECT id, ts, metric, path, region, ip, referer FROM analytics_events ${whereSql} ` +
    "ORDER BY id DESC LIMIT ?";

  const includeRing = !(params.beforeId !== undefined && params.beforeId > 0);
  const mirrorBucket = params.env ? resolveMirrorBucket(params.env)?.bucket : undefined;
  const needPendingDeletes = Boolean(includeRing && mirrorBucket);
  let rawRows: RecentEventRow[] = [];
  let totalBuffered = 0;
  let d1RingEvents: SpooledAnalyticsEvent[] = [];
  let pendingDeleteSpoolKeys: string[] = [];

  try {
    const batchResults = await db.batch([
      db.prepare(listSql).bind(...binds, limit + 1),
      db.prepare("SELECT COUNT(*) AS total FROM analytics_events"),
      ...(includeRing ? [prepareReadRecentRingStatement(db)] : []),
      ...(needPendingDeletes
        ? [
            db
              .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
              .bind(BLOG_SETTING_KEYS.ANALYTICS_INSIGHTS_STATE),
          ]
        : []),
    ]);
    rawRows = (batchResults[0]?.results ?? []) as RecentEventRow[];
    totalBuffered = Number(
      (batchResults[1]?.results?.[0] as { total?: number } | undefined)?.total ?? 0,
    );
    if (includeRing) {
      d1RingEvents = decodeRecentRingJson(
        (batchResults[2]?.results?.[0] as { value_json?: string } | undefined)?.value_json,
      );
    }
    if (needPendingDeletes) {
      const state = parseCompactionStateJson(
        (batchResults[3]?.results?.[0] as { value_json?: string } | undefined)?.value_json,
      );
      pendingDeleteSpoolKeys = state.pendingDeleteSpoolKeys ?? [];
    }
  } catch (error) {
    if (!isMissingTableError(error)) {
      throw error;
    }
  }

  // Merge uncompacted R2 spool + compact D1 ring buffer events on initial page load (beforeId unset).
  let spooledEvents: SpooledAnalyticsEvent[] = [];
  if (mirrorBucket && includeRing) {
    try {
      const excludeKeys = pendingDeleteSpoolKeys.length
        ? new Set(pendingDeleteSpoolKeys)
        : undefined;
      spooledEvents = await readUncompactedSpooledEvents(mirrorBucket, 20, excludeKeys);
    } catch (err) {
      console.warn("[analytics-insights] Failed reading R2 uncompacted spool events:", err);
    }
  }

  let ringRows: RecentEventRow[] = [];
  if (includeRing && (spooledEvents.length > 0 || d1RingEvents.length > 0)) {
    const mergedEvents =
      spooledEvents.length > 0 && d1RingEvents.length > 0
        ? [...spooledEvents, ...d1RingEvents].sort((a, b) => b.ts - a.ts)
        : spooledEvents.length > 0
          ? [...spooledEvents].sort((a, b) => b.ts - a.ts)
          : d1RingEvents;
    const searchLower = trimmedSearch.toLowerCase();
    const filtered = mergedEvents.filter((ev) => {
      if (params.metric === "visit" && ev.metric !== METRIC.VISIT) return false;
      if (params.metric === "comment" && ev.metric !== METRIC.COMMENT) return false;
      if (searchLower) {
        const hay = `${ev.path}\n${ev.referer}\n${ev.ip}\n${ev.region}`.toLowerCase();
        if (!hay.includes(searchLower)) return false;
      }
      return true;
    });
    totalBuffered += mergedEvents.length;
    ringRows = filtered.map((ev, idx) => ({
      id: -(idx + 1),
      ts: ev.ts,
      metric: ev.metric,
      path: ev.path,
      region: ev.region,
      ip: ev.ip,
      referer: ev.referer,
    }));
  }

  const combinedRows =
    ringRows.length > 0
      ? [...ringRows, ...rawRows].sort((a, b) => b.ts - a.ts || b.id - a.id)
      : rawRows;
  const hasMore = combinedRows.length > limit;
  const pageRows = hasMore ? combinedRows.slice(0, limit) : combinedRows;
  const titleMap = await resolvePageTitles(
    db,
    pageRows.map((row) => row.path),
  );

  const items: AnalyticsRecentEventDTO[] = pageRows.map((row) => {
    const slug = extractSlugFromPath(row.path);
    const pageTitle = slug ? titleMap.get(slug) : undefined;
    const safeReferer = sanitizeRefererUrl(row.referer, params.siteOrigin, row.path);
    return {
      id: Number(row.id),
      ts: Number(row.ts),
      metric: Number(row.metric) === METRIC.COMMENT ? "comment" : "visit",
      path: row.path,
      ...(pageTitle ? { pageTitle } : {}),
      region: row.region || "unknown",
      ip: row.ip || "unknown",
      referer: safeReferer,
      refererKey: normalizeRefererKey(safeReferer),
    };
  });

  const lastItem = items[items.length - 1];
  const nextCursor = hasMore && lastItem && lastItem.id > 0 ? lastItem.id : null;
  return {
    items,
    hasMore: hasMore && nextCursor !== null,
    nextCursor,
    totalBuffered,
  };
}
