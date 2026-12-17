import type { RinD1Database } from "@openrin/contracts";
import { isMissingTableError } from "@openrin/core/fast-reader";
import {
  type D1ResourceSourceConfig,
  deleteD1ResourceRow,
  EdgeD1Driver,
  insertD1ResourceRow,
  queryD1ResourceList,
  updateD1ResourceRow,
} from "@openrin/edge-core";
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

const MONITOR_TABLE_SOURCE: D1ResourceSourceConfig = {
  kind: "d1-table",
  table: "status_monitors",
  defaultSort: { field: "id", dir: "asc" },
};

const MONITOR_SELECT_COLS = [
  "name",
  "slug",
  "url",
  "group_name",
  "method",
  "expected_status",
  "timeout_ms",
  "interval_sec",
  "enabled",
  "status",
  "last_latency_ms",
  "last_checked_at",
] as const;

const MONITOR_SEARCH_COLS = ["name", "slug", "url", "group_name"] as const;
const MONITOR_FILTER_COLS = new Set(["status"]);
const MONITOR_CREATE_COLS = new Set([
  "name",
  "slug",
  "url",
  "group_name",
  "method",
  "expected_status",
  "timeout_ms",
  "interval_sec",
  "enabled",
]);
const MONITOR_UPDATE_COLS = new Set([
  "name",
  "url",
  "group_name",
  "method",
  "expected_status",
  "timeout_ms",
  "interval_sec",
  "enabled",
]);

function slugifyMonitorName(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || `monitor-${Math.random().toString(36).slice(2, 8)}`;
}

async function generateUniqueMonitorSlug(db: RinD1Database, name: string): Promise<string> {
  const base = slugifyMonitorName(name);
  let candidate = base;
  for (let i = 2; i <= 50; i += 1) {
    const existing = await db
      .prepare("SELECT 1 AS found FROM status_monitors WHERE slug = ? LIMIT 1")
      .bind(candidate)
      .first<{ found: number }>();
    if (!existing) return candidate;
    candidate = `${base}-${i}`;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function normalizeMonitorRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    enabled: Boolean(row.enabled),
  };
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
    optional: ["cron", "queue", "mcp", "resources", "notifier"],
  },
  apply(ctx) {
    const router = ctx.require("router");
    const dbSvc = ctx.require("db");
    const settingsSvc = ctx.require("settings");

    const emitStatusChange = async (outcome: ProbeOutcome, url?: string) => {
      if (!outcome.changed) return;
      await ctx.emit.parallel("monitor:status-changed", outcome);
      const notifier = ctx.service("notifier");
      if (!notifier) return;
      if (outcome.currentStatus === "down") {
        await notifier.notify("monitor.down", {
          title: outcome.name,
          summary:
            outcome.error || `HTTP ${outcome.statusCode ?? "timeout"} (${outcome.latencyMs} ms)`,
          url: url ?? "",
          monitorSlug: outcome.slug,
          statusCode: outcome.statusCode,
          latencyMs: outcome.latencyMs,
          error: outcome.error,
        });
      } else if (outcome.previousStatus === "down" && outcome.currentStatus === "operational") {
        await notifier.notify("monitor.recovered", {
          title: outcome.name,
          summary: `HTTP ${outcome.statusCode ?? 200} (${outcome.latencyMs} ms)`,
          url: url ?? "",
          monitorSlug: outcome.slug,
          statusCode: outcome.statusCode,
          latencyMs: outcome.latencyMs,
        });
      }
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
      await emitStatusChange(outcome, row.url);
      return outcome;
    };

    ctx.provide("monitors", { probeMonitor: probeByIdOrSlug });
    ctx.onDispose(router.route("/v1/monitors", createPublicMonitorRoutes()));

    ctx.inject(["notifier"], (nCtx) => {
      const notifier = nCtx.require("notifier");
      if (!notifier.registerEvent) return;
      nCtx.onDispose(
        notifier.registerEvent({
          id: "monitor.down",
          name: "Monitor Down",
          description: "Triggered when an enabled monitor probe transitions to down.",
          i18n: {
            "zh-CN": { name: "监控目标离线", description: "启用的监控目标探测转为离线时触发" },
            "zh-TW": { name: "監控目標離線", description: "啟用的監控目標探測轉為離線時觸發" },
            ja: {
              name: "監視ターゲット停止",
              description: "有効な監視ターゲットが停止状態に遷移したときに送信",
            },
          },
          variables: [
            "siteName",
            "title",
            "content",
            "url",
            "monitorSlug",
            "statusCode",
            "latencyMs",
          ],
          samplePayload: {
            title: "Main API",
            summary: "HTTP 503 (412 ms)",
            url: "https://api.example.com/health",
            monitorSlug: "main-api",
            statusCode: 503,
            latencyMs: 412,
          },
        }),
      );
      nCtx.onDispose(
        notifier.registerEvent({
          id: "monitor.recovered",
          name: "Monitor Recovered",
          description: "Triggered when a down monitor recovers to operational.",
          i18n: {
            "zh-CN": { name: "监控目标恢复", description: "离线监控目标恢复正常运行时触发" },
            "zh-TW": { name: "監控目標恢復", description: "離線監控目標恢復正常運作時觸發" },
            ja: {
              name: "監視ターゲット復旧",
              description: "停止中の監視ターゲットが正常稼働に復旧したときに送信",
            },
          },
          variables: [
            "siteName",
            "title",
            "content",
            "url",
            "monitorSlug",
            "statusCode",
            "latencyMs",
          ],
          samplePayload: {
            title: "Main API",
            summary: "HTTP 200 (84 ms)",
            url: "https://api.example.com/health",
            monitorSlug: "main-api",
            statusCode: 200,
            latencyMs: 84,
          },
        }),
      );
    });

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
                await emitStatusChange(outcome, monitor.url);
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
          await emitStatusChange(outcome, row.url);
        }),
      );
    });

    ctx.inject(["resources"], (resCtx) => {
      const resources = resCtx.require("resources") as ResourceRuntimeService;
      const edgeDb = new EdgeD1Driver(dbSvc.raw as never);
      resCtx.onDispose(
        resources.register("monitors", {
          id: "targets",
          label: "Monitors",
          icon: "activity",
          navOrder: 10,
          permission: "site:manage",
          source: {
            kind: "adapter",
            async list(q) {
              const res = await queryD1ResourceList(
                edgeDb,
                "monitors",
                MONITOR_TABLE_SOURCE,
                MONITOR_SELECT_COLS,
                MONITOR_SEARCH_COLS,
                MONITOR_FILTER_COLS,
                q,
              );
              return {
                total: res.total,
                items: res.items.map(normalizeMonitorRow),
              };
            },
            async create(data) {
              const slug = await generateUniqueMonitorSlug(dbSvc.raw, String(data.name ?? ""));
              const enabled = data.enabled === false || data.enabled === 0 ? 0 : 1;
              const row = await insertD1ResourceRow(
                edgeDb,
                "monitors",
                MONITOR_TABLE_SOURCE,
                { ...data, slug, enabled },
                MONITOR_CREATE_COLS,
              );
              await settingsSvc.bumpCacheEpoch();
              return normalizeMonitorRow(row);
            },
            async update(id, data) {
              const nextData: Record<string, unknown> = { ...data };
              if ("enabled" in nextData) {
                nextData.enabled = nextData.enabled === false || nextData.enabled === 0 ? 0 : 1;
              }
              const row = await updateD1ResourceRow(
                edgeDb,
                "monitors",
                MONITOR_TABLE_SOURCE,
                id,
                nextData,
                MONITOR_UPDATE_COLS,
              );
              if (row) {
                await settingsSvc.bumpCacheEpoch();
                return normalizeMonitorRow(row);
              }
              return null;
            },
            async remove(id) {
              const ok = await deleteD1ResourceRow(edgeDb, "monitors", MONITOR_TABLE_SOURCE, id);
              if (ok) await settingsSvc.bumpCacheEpoch();
              return ok;
            },
          },
          columns: [
            {
              key: "name",
              label: "Name",
              searchable: true,
              sortable: true,
              i18n: { en: "Name", "zh-CN": "名称", "zh-TW": "名稱", ja: "名前" },
              role: "title",
            } as never,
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
              i18n: { en: "Status", "zh-CN": "状态", "zh-TW": "狀態", ja: "状態" },
              role: "badge",
              badgeLabels: {
                operational: { en: "Operational", "zh-CN": "正常", "zh-TW": "正常", ja: "正常" },
                degraded: { en: "Degraded", "zh-CN": "降级", "zh-TW": "降級", ja: "低下" },
                down: { en: "Down", "zh-CN": "中断", "zh-TW": "中斷", ja: "停止" },
                unknown: { en: "Unknown", "zh-CN": "未知", "zh-TW": "未知", ja: "不明" },
              },
            } as never,
            {
              key: "enabled",
              label: "Enabled",
              type: "boolean",
              i18n: { en: "Enabled", "zh-CN": "启用", "zh-TW": "啟用", ja: "有効" },
              role: "badge",
            } as never,
            {
              key: "url",
              label: "URL",
              type: "url",
              searchable: true,
              i18n: { en: "URL", "zh-CN": "目标地址", "zh-TW": "目標網址", ja: "URL" },
              role: "subtitle",
            } as never,
            {
              key: "group_name",
              label: "Group",
              sortable: true,
              i18n: { en: "Group", "zh-CN": "分组", "zh-TW": "分組", ja: "グループ" },
              role: "meta",
            } as never,
            {
              key: "last_latency_ms",
              label: "Latency",
              type: "number",
              i18n: { en: "Latency", "zh-CN": "延迟", "zh-TW": "延遲", ja: "レイテンシ" },
              role: "meta",
              suffix: " ms",
            } as never,
            {
              key: "last_checked_at",
              label: "Checked At",
              type: "date",
              i18n: { en: "Last Check", "zh-CN": "最近探测", "zh-TW": "最近探測", ja: "最終確認" },
              role: "meta",
            } as never,
          ],
          filters: [
            {
              key: "status",
              label: "Status",
              i18n: { en: "Status", "zh-CN": "状态", "zh-TW": "狀態", ja: "状態" },
              options: [
                {
                  label: "Operational",
                  value: "operational",
                  i18n: {
                    en: "Operational",
                    "zh-CN": "运行正常",
                    "zh-TW": "運作正常",
                    ja: "正常稼働",
                  },
                },
                {
                  label: "Degraded",
                  value: "degraded",
                  i18n: { en: "Degraded", "zh-CN": "性能降级", "zh-TW": "效能降級", ja: "低下" },
                },
                {
                  label: "Down",
                  value: "down",
                  i18n: { en: "Down", "zh-CN": "服务中断", "zh-TW": "服務中斷", ja: "停止" },
                },
                {
                  label: "Unknown",
                  value: "unknown",
                  i18n: { en: "Unknown", "zh-CN": "未知", "zh-TW": "未知", ja: "不明" },
                },
              ],
            } as never,
          ],
          form: {
            fields: [
              {
                key: "name",
                label: "Name",
                type: "string",
                required: true,
                i18n: {
                  en: { label: "Name", placeholder: "Main API" },
                  "zh-CN": { label: "名称", placeholder: "主站接口" },
                  "zh-TW": { label: "名稱", placeholder: "主站介面" },
                  ja: { label: "名前", placeholder: "メイン API" },
                },
              },
              {
                key: "url",
                label: "Target URL",
                type: "url",
                required: true,
                i18n: {
                  en: { label: "Target URL", placeholder: "https://example.com/health" },
                  "zh-CN": { label: "探测地址", placeholder: "https://example.com/health" },
                  "zh-TW": { label: "探測網址", placeholder: "https://example.com/health" },
                  ja: { label: "監視 URL", placeholder: "https://example.com/health" },
                },
              },
              {
                key: "enabled",
                label: "Enabled",
                type: "boolean",
                defaultValue: true,
                i18n: {
                  en: { label: "Enable periodic probing" },
                  "zh-CN": { label: "启用定时探测" },
                  "zh-TW": { label: "啟用定時探測" },
                  ja: { label: "定期プローブを有効にする" },
                },
              },
              {
                key: "group_name",
                label: "Group",
                type: "string",
                defaultValue: "Core",
                section: "advanced",
                i18n: {
                  en: { label: "Group" },
                  "zh-CN": { label: "分组名称" },
                  "zh-TW": { label: "分組名稱" },
                  ja: { label: "グループ" },
                },
              } as never,
              {
                key: "method",
                label: "HTTP Method",
                type: "select",
                defaultValue: "GET",
                section: "advanced",
                i18n: {
                  en: { label: "HTTP Method" },
                  "zh-CN": { label: "请求方法" },
                  "zh-TW": { label: "請求方法" },
                  ja: { label: "HTTP メソッド" },
                },
                options: [
                  { label: "GET", value: "GET" },
                  { label: "HEAD", value: "HEAD" },
                ],
              } as never,
              {
                key: "expected_status",
                label: "Expected HTTP Status",
                type: "number",
                defaultValue: 200,
                section: "advanced",
                i18n: {
                  en: { label: "Expected HTTP Status" },
                  "zh-CN": { label: "期望状态码" },
                  "zh-TW": { label: "預期狀態碼" },
                  ja: { label: "期待 HTTP ステータス" },
                },
              } as never,
              {
                key: "timeout_ms",
                label: "Timeout (ms)",
                type: "number",
                defaultValue: 5000,
                section: "advanced",
                i18n: {
                  en: { label: "Timeout (ms)" },
                  "zh-CN": { label: "超时时间（毫秒）" },
                  "zh-TW": { label: "逾時時間（毫秒）" },
                  ja: { label: "タイムアウト (ms)" },
                },
              } as never,
              {
                key: "interval_sec",
                label: "Interval (sec)",
                type: "number",
                defaultValue: 60,
                section: "advanced",
                i18n: {
                  en: { label: "Check Interval (sec)" },
                  "zh-CN": { label: "探测间隔（秒）" },
                  "zh-TW": { label: "探測間隔（秒）" },
                  ja: { label: "監視間隔（秒）" },
                },
              } as never,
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
                return { updated };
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
