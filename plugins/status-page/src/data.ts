import type { RinD1Database } from "@openrin/contracts/lite";
import { isMissingTableError } from "@openrin/core/fast-reader";

export interface StatusMonitorItem {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly groupName: string;
  readonly status: string;
  readonly lastLatencyMs: number | null;
  readonly lastCheckedAt: string | null;
  readonly uptimePct: number;
  readonly recentChecks: ReadonlyArray<{ status: string; latencyMs: number; checkedAt: string }>;
}

export interface StatusIncidentItem {
  readonly id: number;
  readonly title: string;
  readonly severity: string;
  readonly status: string;
  readonly source: string;
  readonly monitorSlug: string | null;
  readonly summary: string;
  readonly startedAt: string;
  readonly resolvedAt: string | null;
}

export interface StatusOverviewData {
  readonly overall: "operational" | "degraded" | "outage" | "empty";
  readonly monitors: StatusMonitorItem[];
  readonly activeIncidents: StatusIncidentItem[];
  readonly recentIncidents: StatusIncidentItem[];
}

export interface IncidentDetailData {
  readonly incident: StatusIncidentItem;
  readonly updates: ReadonlyArray<{
    readonly id: number;
    readonly status: string;
    readonly message: string;
    readonly createdAt: string;
  }>;
}

async function safeAll<T>(db: RinD1Database, sql: string, args: unknown[] = []): Promise<T[]> {
  try {
    const stmt = db.prepare(sql);
    const res = await (args.length > 0 ? stmt.bind(...args) : stmt).all<T>();
    return res.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

export async function fetchStatusOverview(db: RinD1Database): Promise<StatusOverviewData> {
  const rawMonitors = await safeAll<{
    id: number;
    slug: string;
    name: string;
    group_name: string;
    status: string;
    last_latency_ms: number | null;
    last_checked_at: string | null;
  }>(
    db,
    "SELECT id, slug, name, group_name, status, last_latency_ms, last_checked_at FROM status_monitors WHERE enabled = 1 ORDER BY group_name ASC, id ASC",
  );

  const rawChecks =
    rawMonitors.length > 0
      ? await safeAll<{
          monitor_id: number;
          status: string;
          latency_ms: number;
          checked_at: string;
        }>(
          db,
          "SELECT monitor_id, status, latency_ms, checked_at FROM status_checks ORDER BY id DESC LIMIT 600",
        )
      : [];

  const checksByMonitor = new Map<
    number,
    Array<{ status: string; latencyMs: number; checkedAt: string }>
  >();
  for (const row of rawChecks) {
    const list = checksByMonitor.get(row.monitor_id) ?? [];
    if (list.length < 30) {
      list.push({ status: row.status, latencyMs: row.latency_ms, checkedAt: row.checked_at });
      checksByMonitor.set(row.monitor_id, list);
    }
  }

  const monitors: StatusMonitorItem[] = rawMonitors.map((m) => {
    const recent = (checksByMonitor.get(m.id) ?? []).reverse();
    const okCount = recent.filter((c) => c.status !== "down").length;
    const uptimePct = recent.length > 0 ? Math.round((okCount / recent.length) * 1000) / 10 : 100;
    return {
      id: m.id,
      slug: m.slug,
      name: m.name,
      groupName: m.group_name,
      status: m.status,
      lastLatencyMs: m.last_latency_ms,
      lastCheckedAt: m.last_checked_at,
      uptimePct,
      recentChecks: recent,
    };
  });

  const rawIncidents = await safeAll<{
    id: number;
    title: string;
    severity: string;
    status: string;
    source: string;
    monitor_slug: string | null;
    summary: string;
    started_at: string;
    resolved_at: string | null;
  }>(
    db,
    "SELECT id, title, severity, status, source, monitor_slug, summary, started_at, resolved_at FROM status_incidents ORDER BY started_at DESC, id DESC LIMIT 25",
  );

  const mappedIncidents: StatusIncidentItem[] = rawIncidents.map((inc) => ({
    id: inc.id,
    title: inc.title,
    severity: inc.severity,
    status: inc.status,
    source: inc.source,
    monitorSlug: inc.monitor_slug,
    summary: inc.summary,
    startedAt: inc.started_at,
    resolvedAt: inc.resolved_at,
  }));

  const activeIncidents = mappedIncidents.filter((i) => i.status !== "resolved");
  const recentIncidents = mappedIncidents.filter((i) => i.status === "resolved").slice(0, 10);

  let overall: StatusOverviewData["overall"] = "operational";
  if (monitors.length === 0 && activeIncidents.length === 0) {
    overall = "empty";
  } else if (
    monitors.some((m) => m.status === "down") ||
    activeIncidents.some((i) => i.severity === "critical")
  ) {
    overall = "outage";
  } else if (monitors.some((m) => m.status === "degraded") || activeIncidents.length > 0) {
    overall = "degraded";
  }

  return { overall, monitors, activeIncidents, recentIncidents };
}

export async function fetchIncidentsList(db: RinD1Database): Promise<StatusIncidentItem[]> {
  const rows = await safeAll<{
    id: number;
    title: string;
    severity: string;
    status: string;
    source: string;
    monitor_slug: string | null;
    summary: string;
    started_at: string;
    resolved_at: string | null;
  }>(
    db,
    "SELECT id, title, severity, status, source, monitor_slug, summary, started_at, resolved_at FROM status_incidents ORDER BY started_at DESC, id DESC LIMIT 50",
  );
  return rows.map((inc) => ({
    id: inc.id,
    title: inc.title,
    severity: inc.severity,
    status: inc.status,
    source: inc.source,
    monitorSlug: inc.monitor_slug,
    summary: inc.summary,
    startedAt: inc.started_at,
    resolvedAt: inc.resolved_at,
  }));
}

export async function fetchIncidentDetail(
  db: RinD1Database,
  id: number,
): Promise<IncidentDetailData | null> {
  const rows = await safeAll<{
    id: number;
    title: string;
    severity: string;
    status: string;
    source: string;
    monitor_slug: string | null;
    summary: string;
    started_at: string;
    resolved_at: string | null;
  }>(
    db,
    "SELECT id, title, severity, status, source, monitor_slug, summary, started_at, resolved_at FROM status_incidents WHERE id = ? LIMIT 1",
    [id],
  );
  const inc = rows[0];
  if (!inc) return null;

  const updates = await safeAll<{
    id: number;
    status: string;
    message: string;
    created_at: string;
  }>(
    db,
    "SELECT id, status, message, created_at FROM status_incident_updates WHERE incident_id = ? ORDER BY id ASC",
    [id],
  );

  return {
    incident: {
      id: inc.id,
      title: inc.title,
      severity: inc.severity,
      status: inc.status,
      source: inc.source,
      monitorSlug: inc.monitor_slug,
      summary: inc.summary,
      startedAt: inc.started_at,
      resolvedAt: inc.resolved_at,
    },
    updates: updates.map((u) => ({
      id: u.id,
      status: u.status,
      message: u.message,
      createdAt: u.created_at,
    })),
  };
}

export async function fetchMonitorBadgeData(
  db: RinD1Database,
  idOrSlug: string,
): Promise<{ name: string; status: string; latencyMs: number | null } | null> {
  const key = idOrSlug.trim();
  if (!key) return null;
  const isNumeric = /^\d+$/.test(key);
  const rows = await safeAll<{
    name: string;
    status: string;
    last_latency_ms: number | null;
  }>(
    db,
    isNumeric
      ? "SELECT name, status, last_latency_ms FROM status_monitors WHERE id = ? LIMIT 1"
      : "SELECT name, status, last_latency_ms FROM status_monitors WHERE slug = ? LIMIT 1",
    [isNumeric ? Number(key) : key],
  );
  const row = rows[0];
  if (!row) return null;
  return { name: row.name, status: row.status, latencyMs: row.last_latency_ms };
}
