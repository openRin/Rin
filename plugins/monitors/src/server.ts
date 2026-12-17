import type { RinD1Database } from "@openrin/contracts";
import { isMissingTableError } from "@openrin/core/fast-reader";
import type { ResourceRuntimeService } from "@openrin/edge-core/resources";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { Router } from "@openrin/server";
import { MONITORS_MIGRATIONS } from "./migrations.ts";
import { executeMonitorProbe, type MonitorRow, type ProbeOutcome } from "./probe.ts";

export { MONITORS_MIGRATIONS };

export interface MonitorsServiceApi {
  probeMonitor(idOrSlug: string | number): Promise<ProbeOutcome | null>;
}

declare module "@openrin/plugin-kernel" {
  interface Services {
    monitors: MonitorsServiceApi;
  }
}

async function listPublicMonitors(db: RinD1Database) {
  let monitors: MonitorRow[];
  let checksResults: Array<{
    monitor_id: number;
    status: string;
    latency_ms: number;
    checked_at: string;
  }>;
  try {
    const monitorsRes = await db
      .prepare(
        "SELECT id, slug, name, url, method, expected_status, timeout_ms, interval_sec, group_name, enabled, status, last_latency_ms, last_status_code, last_error, last_checked_at FROM status_monitors WHERE enabled = 1 ORDER BY group_name ASC, id ASC",
      )
      .all<MonitorRow>();
    monitors = monitorsRes.results ?? [];
    const checksRes =
      monitors.length > 0
        ? await db
            .prepare(
              "SELECT monitor_id, status, latency_ms, checked_at FROM status_checks ORDER BY id DESC LIMIT 600",
            )
            .all<{ monitor_id: number; status: string; latency_ms: number; checked_at: string }>()
        : { results: [] };
    checksResults = checksRes.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }

  const checksByMonitor = new Map<
    number,
    Array<{ status: string; latencyMs: number; checkedAt: string }>
  >();
  for (const c of checksResults) {
    const arr = checksByMonitor.get(c.monitor_id) ?? [];
    if (arr.length < 30) {
      arr.push({ status: c.status, latencyMs: c.latency_ms, checkedAt: c.checked_at });
      checksByMonitor.set(c.monitor_id, arr);
    }
  }

  return monitors.map((m) => {
    const recent = (checksByMonitor.get(m.id) ?? []).reverse();
    const okCount = recent.filter((c) => c.status !== "down").length;
    const uptimePct = recent.length > 0 ? Math.round((okCount / recent.length) * 1000) / 10 : 100;
    return {
      ...m,
      uptimePct,
      recentChecks: recent,
    };
  });
}

function createPublicMonitorRoutes() {
  const app = new Router<ServerEnv>();
  app.get("/", async (c) => {
    const items = await listPublicMonitors(c.get("rawDb") as unknown as RinD1Database);
    c.header("Cache-Control", "public, max-age=15, s-maxage=30, stale-while-revalidate=60");
    return c.json({ items });
  });
  return app;
}

export const monitorsServerPlugin = defineServerPlugin({
  id: "monitors",
  name: "Service Monitors",
  description: "Edge uptime monitors, Cron + Queue HTTP probes, and status transition events",
  defaultEnabled: true,
  ownedTables: ["status_monitors", "status_checks"],
  migrations: MONITORS_MIGRATIONS,
  inject: {
    required: ["router", "db", "settings"],
    optional: ["cron", "queue", "mcp", "resources"],
  },
  apply(ctx) {
    const router = ctx.require("router");
    const dbSvc = ctx.require("db");
    const settingsSvc = ctx.require("settings");

    const emitStatusChange = async (outcome: ProbeOutcome) => {
      if (!outcome.changed) return;
      await ctx.emit.parallel("monitor:status-changed", outcome);
    };

    const probeByIdOrSlug = async (idOrSlug: string | number): Promise<ProbeOutcome | null> => {
      const key = String(idOrSlug).trim();
      if (!key) return null;
      const isNumeric = /^\d+$/.test(key);
      const row = await dbSvc.raw
        .prepare(
          isNumeric
            ? "SELECT * FROM status_monitors WHERE id = ? LIMIT 1"
            : "SELECT * FROM status_monitors WHERE slug = ? LIMIT 1",
        )
        .bind(isNumeric ? Number(key) : key)
        .first<MonitorRow>();
      if (!row) return null;
      const outcome = await executeMonitorProbe(dbSvc.raw, row);
      await settingsSvc.bumpCacheEpoch();
      await emitStatusChange(outcome);
      return outcome;
    };

    ctx.provide("monitors", { probeMonitor: probeByIdOrSlug });
    ctx.onDispose(router.route("/v1/monitors", createPublicMonitorRoutes()));

    ctx.inject(["cron"], (cCtx) => {
      const cron = cCtx.require("cron");
      const queue = ctx.service("queue");
      cCtx.onDispose(
        cron.register("monitors:schedule", async ({ db, env, execCtx }) => {
          const res = await db
            .prepare("SELECT * FROM status_monitors WHERE enabled = 1 ORDER BY id ASC")
            .all<MonitorRow>();
          for (const monitor of res.results ?? []) {
            if (queue) {
              await queue.enqueue(env, execCtx, {
                type: "monitors:probe",
                data: { monitorId: monitor.id },
              });
            } else {
              const outcome = await executeMonitorProbe(db, monitor);
              if (outcome.changed) {
                await settingsSvc.bumpCacheEpoch();
                await emitStatusChange(outcome);
              }
            }
          }
        }),
      );
    });

    ctx.inject(["queue"], (qCtx) => {
      const queue = qCtx.require("queue");
      qCtx.onDispose(
        queue.register("monitors:probe", async (data, taskCtx) => {
          const monitorId = Number(data.monitorId);
          if (!Number.isInteger(monitorId) || monitorId <= 0) return;
          const row = await taskCtx.db
            .prepare("SELECT * FROM status_monitors WHERE id = ? LIMIT 1")
            .bind(monitorId)
            .first<MonitorRow>();
          if (!row || !row.enabled) return;
          const outcome = await executeMonitorProbe(taskCtx.db, row);
          await settingsSvc.bumpCacheEpoch();
          await emitStatusChange(outcome);
        }),
      );
    });

    ctx.inject(["resources"], (resCtx) => {
      const resources = resCtx.require("resources") as ResourceRuntimeService;
      resCtx.onDispose(
        resources.register("monitors", {
          id: "targets",
          label: "Monitors",
          icon: "activity",
          navOrder: 10,
          permission: "site:manage",
          source: {
            kind: "d1-table",
            table: "status_monitors",
            defaultSort: { field: "id", dir: "asc" },
          },
          columns: [
            { key: "name", label: "Name", searchable: true, sortable: true },
            { key: "slug", label: "Slug", searchable: true },
            { key: "url", label: "URL", type: "url", searchable: true },
            { key: "group_name", label: "Group", sortable: true },
            {
              key: "status",
              label: "Status",
              type: "badge",
              badgeTones: {
                operational: "success",
                degraded: "warning",
                down: "danger",
                unknown: "muted",
              },
            },
            { key: "last_latency_ms", label: "Latency (ms)", type: "number" },
          ],
          filters: [
            {
              key: "status",
              label: "Status",
              options: [
                { label: "Operational", value: "operational" },
                { label: "Degraded", value: "degraded" },
                { label: "Down", value: "down" },
                { label: "Unknown", value: "unknown" },
              ],
            },
          ],
          form: {
            fields: [
              { key: "name", label: "Name", type: "string", required: true },
              { key: "slug", label: "Slug", type: "string", required: true },
              { key: "url", label: "Target URL", type: "url", required: true },
              {
                key: "method",
                label: "HTTP Method",
                type: "select",
                defaultValue: "GET",
                options: [
                  { label: "GET", value: "GET" },
                  { label: "HEAD", value: "HEAD" },
                ],
              },
              {
                key: "expected_status",
                label: "Expected HTTP Status",
                type: "number",
                defaultValue: 200,
              },
              { key: "timeout_ms", label: "Timeout (ms)", type: "number", defaultValue: 5000 },
              { key: "group_name", label: "Group", type: "string", defaultValue: "Core" },
              { key: "enabled", label: "Enabled (1 or 0)", type: "number", defaultValue: 1 },
            ],
          },
          actions: [
            {
              id: "probe-now",
              label: "Probe Now",
              scope: "both",
              async handler({ ids }) {
                let updated = 0;
                for (const id of ids) {
                  const res = await probeByIdOrSlug(id);
                  if (res) updated += 1;
                }
                return { updated, message: `Probed ${updated} monitor(s)` };
              },
            },
          ],
        }),
      );
    });

    ctx.inject(["mcp"], (mcpCtx) => {
      const mcp = mcpCtx.require("mcp");
      mcpCtx.onDispose(
        mcp.registerTool({
          name: "list_monitors",
          description: "List configured uptime monitors and their latest status and latency.",
          inputSchema: { type: "object", properties: {} },
          mutating: false,
          async execute(_args, execCtx) {
            const items = await listPublicMonitors(execCtx.rawDb);
            return { data: { items } };
          },
        }),
      );
      mcpCtx.onDispose(
        mcp.registerTool({
          name: "probe_monitor",
          description: "Run an immediate HTTP availability probe for a monitor by id or slug.",
          inputSchema: {
            type: "object",
            properties: {
              target: { type: "string", description: "Monitor numeric ID or slug" },
            },
            required: ["target"],
          },
          mutating: true,
          anyPermissions: ["site:manage"],
          async execute(args) {
            const target = String(args.target ?? "").trim();
            const outcome = await probeByIdOrSlug(target);
            if (!outcome) {
              return { data: { error: `Monitor "${target}" not found` }, isError: true };
            }
            return { data: outcome, mutated: true };
          },
        }),
      );
    });
  },
});

export default monitorsServerPlugin;
