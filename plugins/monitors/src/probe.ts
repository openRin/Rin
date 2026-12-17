import type { RinD1Database } from "@openrin/contracts";

export type MonitorStatus = "unknown" | "operational" | "degraded" | "down";

export interface MonitorRow {
  id: number;
  slug: string;
  name: string;
  url: string;
  method: string;
  expected_status: number;
  timeout_ms: number;
  interval_sec: number;
  group_name: string;
  enabled: number;
  status: MonitorStatus;
  last_latency_ms: number | null;
  last_status_code: number | null;
  last_error: string | null;
  last_checked_at: string | null;
}

export interface ProbeOutcome {
  readonly monitorId: number;
  readonly slug: string;
  readonly name: string;
  readonly previousStatus: MonitorStatus;
  readonly currentStatus: MonitorStatus;
  readonly changed: boolean;
  readonly statusCode: number | null;
  readonly latencyMs: number;
  readonly error: string | null;
  readonly checkedAt: string;
}

export async function executeMonitorProbe(
  db: RinD1Database,
  monitor: MonitorRow,
  fetchImpl: typeof fetch = fetch,
): Promise<ProbeOutcome> {
  const timeoutMs = Math.max(500, Math.min(30_000, Number(monitor.timeout_ms) || 5000));
  const expectedStatus = Number(monitor.expected_status) || 200;
  const method = (monitor.method || "GET").toUpperCase();
  const t0 = Date.now();
  const checkedAt = new Date().toISOString();

  let statusCode: number | null = null;
  let error: string | null = null;
  let currentStatus: MonitorStatus = "down";

  try {
    const res = await fetchImpl(monitor.url, {
      method,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": "Rin-Edge-Status/1.0" },
    });
    await res.body?.cancel().catch(() => {});
    statusCode = res.status;
    const elapsed = Math.max(1, Date.now() - t0);
    if (res.status === expectedStatus) {
      currentStatus = elapsed >= timeoutMs * 0.7 ? "degraded" : "operational";
    } else {
      currentStatus = "down";
      error = `Unexpected HTTP ${res.status} (expected ${expectedStatus})`;
    }
  } catch (err) {
    currentStatus = "down";
    error = err instanceof Error ? err.message : String(err);
  }

  const latencyMs = Math.max(1, Date.now() - t0);
  const previousStatus = (monitor.status || "unknown") as MonitorStatus;
  const changed = previousStatus !== currentStatus;

  await db.batch([
    db
      .prepare(
        "INSERT INTO status_checks (monitor_id, status, status_code, latency_ms, error, checked_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(monitor.id, currentStatus, statusCode, latencyMs, error, checkedAt),
    db
      .prepare(
        "UPDATE status_monitors SET status = ?, last_latency_ms = ?, last_status_code = ?, last_error = ?, last_checked_at = ?, updated_at = ? WHERE id = ?",
      )
      .bind(currentStatus, latencyMs, statusCode, error, checkedAt, checkedAt, monitor.id),
    db
      .prepare(
        "DELETE FROM status_checks WHERE monitor_id = ? AND id NOT IN (SELECT id FROM status_checks WHERE monitor_id = ? ORDER BY id DESC LIMIT 90)",
      )
      .bind(monitor.id, monitor.id),
  ]);

  return {
    monitorId: monitor.id,
    slug: monitor.slug,
    name: monitor.name,
    previousStatus,
    currentStatus,
    changed,
    statusCode,
    latencyMs,
    error,
    checkedAt,
  };
}
