import type { RinD1Database } from "@openrin/contracts";
import { isMissingTableError } from "@openrin/core/fast-reader";
import { chunkArray } from "@openrin/db";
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
import { parseInboundAlertEmail } from "./email-parser.ts";
import { INCIDENTS_MIGRATIONS } from "./migrations.ts";

export { INCIDENTS_MIGRATIONS };

interface IncidentRow {
  id: number;
  title: string;
  severity: string;
  status: string;
  source: string;
  monitor_slug: string | null;
  summary: string;
  reporter_email: string | null;
  started_at: string;
  resolved_at: string | null;
}

interface MonitorStatusChangedEvent {
  monitorId: number;
  slug: string;
  name: string;
  previousStatus: string;
  currentStatus: string;
  statusCode: number | null;
  latencyMs: number;
  error: string | null;
  checkedAt: string;
}

const INCIDENT_TABLE_SOURCE: D1ResourceSourceConfig = {
  kind: "d1-table",
  table: "status_incidents",
  defaultSort: { field: "id", dir: "desc" },
};

const INCIDENT_SELECT_COLS = [
  "title",
  "severity",
  "status",
  "summary",
  "source",
  "monitor_slug",
  "reporter_email",
  "started_at",
  "resolved_at",
] as const;

const INCIDENT_SEARCH_COLS = ["title", "summary", "monitor_slug"] as const;
const INCIDENT_FILTER_COLS = new Set(["status", "severity"]);
const INCIDENT_CREATE_COLS = new Set([
  "title",
  "severity",
  "status",
  "summary",
  "source",
  "monitor_slug",
  "reporter_email",
  "started_at",
  "resolved_at",
  "created_at",
  "updated_at",
]);
const INCIDENT_UPDATE_COLS = new Set([
  "title",
  "severity",
  "status",
  "summary",
  "source",
  "monitor_slug",
  "reporter_email",
  "resolved_at",
  "updated_at",
]);

async function openIncident(
  db: RinD1Database,
  input: {
    title: string;
    severity: string;
    source: string;
    monitorSlug?: string | null;
    summary: string;
    reporterEmail?: string | null;
    message: string;
  },
): Promise<IncidentRow> {
  const nowIso = new Date().toISOString();
  const inserted = await db
    .prepare(
      "INSERT INTO status_incidents (title, severity, status, source, monitor_slug, summary, reporter_email, started_at, created_at, updated_at) VALUES (?, ?, 'investigating', ?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .bind(
      input.title,
      input.severity,
      input.source,
      input.monitorSlug ?? null,
      input.summary,
      input.reporterEmail ?? null,
      nowIso,
      nowIso,
      nowIso,
    )
    .first<IncidentRow>();

  if (inserted) {
    await db
      .prepare(
        "INSERT INTO status_incident_updates (incident_id, status, message, created_at) VALUES (?, 'investigating', ?, ?)",
      )
      .bind(inserted.id, input.message, nowIso)
      .run();
  }
  return inserted!;
}

async function resolveIncidentById(
  db: RinD1Database,
  incidentId: number,
  message: string,
): Promise<IncidentRow | null> {
  const nowIso = new Date().toISOString();
  const updated = await db
    .prepare(
      "UPDATE status_incidents SET status = 'resolved', resolved_at = COALESCE(resolved_at, ?), updated_at = ? WHERE id = ? AND status != 'resolved' RETURNING *",
    )
    .bind(nowIso, nowIso, incidentId)
    .first<IncidentRow>();
  if (!updated) return null;
  await db
    .prepare(
      "INSERT INTO status_incident_updates (incident_id, status, message, created_at) VALUES (?, 'resolved', ?, ?)",
    )
    .bind(updated.id, message, nowIso)
    .run();
  return updated;
}

function createPublicIncidentRoutes() {
  const app = new Router<ServerEnv>();
  app.get("/", async (c) => {
    const db = c.get("rawDb") as unknown as RinD1Database;
    try {
      const res = await db
        .prepare("SELECT * FROM status_incidents ORDER BY started_at DESC, id DESC LIMIT 50")
        .all<IncidentRow>();
      c.header("Cache-Control", "public, max-age=15, s-maxage=30, stale-while-revalidate=60");
      return c.json({ items: res.results ?? [] });
    } catch (err) {
      if (isMissingTableError(err)) {
        return c.json({ items: [] });
      }
      throw err;
    }
  });
  app.get("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: { code: "BAD_REQUEST", message: "Invalid incident id" } }, 400);
    }
    const db = c.get("rawDb") as unknown as RinD1Database;
    try {
      const incident = await db
        .prepare("SELECT * FROM status_incidents WHERE id = ? LIMIT 1")
        .bind(id)
        .first<IncidentRow>();
      if (!incident) {
        return c.json({ error: { code: "NOT_FOUND", message: "Incident not found" } }, 404);
      }
      const updates = await db
        .prepare("SELECT * FROM status_incident_updates WHERE incident_id = ? ORDER BY id ASC")
        .bind(id)
        .all();
      return c.json({ incident, updates: updates.results ?? [] });
    } catch (err) {
      if (isMissingTableError(err)) {
        return c.json({ error: { code: "NOT_FOUND", message: "Incident not found" } }, 404);
      }
      throw err;
    }
  });
  return app;
}

export const incidentsServerPlugin = defineServerPlugin({
  id: "incidents",
  name: "Incident Desk",
  description: "Automated incident lifecycle from monitor events and inbound alert emails",
  defaultEnabled: true,
  ownedTables: ["status_incidents", "status_incident_updates"],
  migrations: INCIDENTS_MIGRATIONS,
  inject: {
    required: ["router", "db", "settings"],
    optional: ["email", "mcp", "resources", "notifier"],
  },
  apply(ctx) {
    const router = ctx.require("router");
    const dbSvc = ctx.require("db");
    const settingsSvc = ctx.require("settings");

    const emitIncidentOpened = async (incident: IncidentRow) => {
      await ctx.emit.parallel("incident:opened", incident);
      const notifier = ctx.service("notifier");
      if (notifier) {
        await notifier.notify("incident.opened", {
          title: incident.title,
          summary: incident.summary,
          severity: incident.severity,
          source: incident.source,
          monitorSlug: incident.monitor_slug ?? "",
          status: incident.status,
        });
      }
    };

    const emitIncidentResolved = async (incident: IncidentRow) => {
      await ctx.emit.parallel("incident:resolved", incident);
      const notifier = ctx.service("notifier");
      if (notifier) {
        await notifier.notify("incident.resolved", {
          title: incident.title,
          summary: incident.summary,
          severity: incident.severity,
          source: incident.source,
          monitorSlug: incident.monitor_slug ?? "",
          status: incident.status,
        });
      }
    };

    ctx.onDispose(router.route("/v1/incidents", createPublicIncidentRoutes()));

    ctx.inject(["notifier"], (nCtx) => {
      const notifier = nCtx.require("notifier");
      if (!notifier.registerEvent) return;
      nCtx.onDispose(
        notifier.registerEvent({
          id: "incident.opened",
          name: "Incident Opened",
          description: "Triggered when a new service incident is created.",
          i18n: {
            "zh-CN": { name: "故障事件开启", description: "新建或自动触发故障事件时发送" },
            "zh-TW": { name: "故障事件開啟", description: "新增或自動觸發故障事件時發送" },
            ja: {
              name: "インシデント発生",
              description: "新しいインシデントが作成されたときに送信",
            },
          },
          variables: [
            "siteName",
            "title",
            "content",
            "severity",
            "source",
            "monitorSlug",
            "status",
          ],
          samplePayload: {
            title: "Main API is down",
            summary: "HTTP 503 returned from edge probe",
            severity: "critical",
            source: "monitor",
            monitorSlug: "main-api",
            status: "investigating",
          },
        }),
      );
      nCtx.onDispose(
        notifier.registerEvent({
          id: "incident.resolved",
          name: "Incident Resolved",
          description: "Triggered when an active service incident is resolved.",
          i18n: {
            "zh-CN": { name: "故障事件已恢复", description: "进行中的故障事件标记为已恢复时发送" },
            "zh-TW": { name: "故障事件已恢復", description: "進行中的故障事件標記為已恢復時發送" },
            ja: {
              name: "インシデント解決",
              description: "対応中のインシデントが解決済みに遷移したときに送信",
            },
          },
          variables: [
            "siteName",
            "title",
            "content",
            "severity",
            "source",
            "monitorSlug",
            "status",
          ],
          samplePayload: {
            title: "Main API is down",
            summary: "Service recovered and latency normalized",
            severity: "critical",
            source: "monitor",
            monitorSlug: "main-api",
            status: "resolved",
          },
        }),
      );
    });

    ctx.on("monitor:status-changed", async (rawEvent) => {
      const ev = rawEvent as MonitorStatusChangedEvent;
      if (!ev?.slug) return;
      if (ev.currentStatus === "down") {
        const active = await dbSvc.raw
          .prepare(
            "SELECT id FROM status_incidents WHERE monitor_slug = ? AND status != 'resolved' LIMIT 1",
          )
          .bind(ev.slug)
          .first<{ id: number }>();
        if (active) return;
        const summary =
          ev.error || `Monitor ${ev.name} failed probe (${ev.statusCode ?? "timeout"})`;
        const opened = await openIncident(dbSvc.raw, {
          title: `${ev.name} is down`,
          severity: "critical",
          source: "monitor",
          monitorSlug: ev.slug,
          summary,
          message: `Automated alert: ${summary}`,
        });
        await settingsSvc.bumpCacheEpoch();
        await emitIncidentOpened(opened);
      } else if (ev.currentStatus === "operational") {
        const active = await dbSvc.raw
          .prepare(
            "SELECT id FROM status_incidents WHERE monitor_slug = ? AND source = 'monitor' AND status != 'resolved' LIMIT 1",
          )
          .bind(ev.slug)
          .first<{ id: number }>();
        if (!active) return;
        const resolved = await resolveIncidentById(
          dbSvc.raw,
          active.id,
          `Monitor ${ev.name} recovered (${ev.latencyMs} ms).`,
        );
        if (resolved) {
          await settingsSvc.bumpCacheEpoch();
          await emitIncidentResolved(resolved);
        }
      }
    });

    ctx.inject(["email"], (emailCtx) => {
      const email = emailCtx.require("email");
      emailCtx.onDispose(
        email.register("incidents:inbound-alert", async ({ db, message }) => {
          const parsed = await parseInboundAlertEmail(message);
          const opened = await openIncident(db, {
            title: parsed.subject,
            severity: parsed.severity,
            source: "email",
            monitorSlug: parsed.monitorSlug,
            summary: parsed.summary,
            reporterEmail: parsed.from,
            message: `Created from inbound alert email (${parsed.from}).`,
          });
          await settingsSvc.bumpCacheEpoch();
          await emitIncidentOpened(opened);
        }),
      );
    });

    ctx.inject(["resources"], (resCtx) => {
      const resources = resCtx.require("resources") as ResourceRuntimeService;
      const edgeDb = new EdgeD1Driver(dbSvc.raw as never);
      resCtx.onDispose(
        resources.register("incidents", {
          id: "events",
          label: "Incidents",
          icon: "alert-triangle",
          navOrder: 20,
          permission: "site:manage",
          source: {
            kind: "adapter",
            async list(q) {
              return queryD1ResourceList(
                edgeDb,
                "incidents",
                INCIDENT_TABLE_SOURCE,
                INCIDENT_SELECT_COLS,
                INCIDENT_SEARCH_COLS,
                INCIDENT_FILTER_COLS,
                q,
              );
            },
            async create(data) {
              const nowIso = new Date().toISOString();
              const status = String(data.status ?? "investigating");
              const row = await insertD1ResourceRow(
                edgeDb,
                "incidents",
                INCIDENT_TABLE_SOURCE,
                {
                  ...data,
                  source: String(data.source ?? "").trim() || "manual",
                  summary: String(data.summary ?? "").trim() || String(data.title ?? ""),
                  started_at: nowIso,
                  resolved_at: status === "resolved" ? nowIso : null,
                  created_at: nowIso,
                  updated_at: nowIso,
                },
                INCIDENT_CREATE_COLS,
              );
              await settingsSvc.bumpCacheEpoch();
              const typed = row as unknown as IncidentRow;
              if (typed.status === "resolved") {
                await emitIncidentResolved(typed);
              } else {
                await emitIncidentOpened(typed);
              }
              return row;
            },
            async update(id, data) {
              const nowIso = new Date().toISOString();
              const nextData: Record<string, unknown> = {
                ...data,
                updated_at: nowIso,
              };
              if (data.status === "resolved") {
                nextData.resolved_at = nowIso;
              } else if (typeof data.status === "string" && data.status !== "resolved") {
                nextData.resolved_at = null;
              }
              const row = await updateD1ResourceRow(
                edgeDb,
                "incidents",
                INCIDENT_TABLE_SOURCE,
                id,
                nextData,
                INCIDENT_UPDATE_COLS,
              );
              if (row) {
                await settingsSvc.bumpCacheEpoch();
                if (data.status === "resolved") {
                  await emitIncidentResolved(row as unknown as IncidentRow);
                }
              }
              return row;
            },
            async remove(id) {
              const ok = await deleteD1ResourceRow(edgeDb, "incidents", INCIDENT_TABLE_SOURCE, id);
              if (ok) await settingsSvc.bumpCacheEpoch();
              return ok;
            },
          },
          columns: [
            {
              key: "title",
              label: "Title",
              searchable: true,
              sortable: true,
              i18n: { en: "Title", "zh-CN": "标题", "zh-TW": "標題", ja: "タイトル" },
              role: "title",
            } as never,
            {
              key: "severity",
              label: "Severity",
              type: "badge",
              badgeTones: { critical: "danger", major: "warning", minor: "muted" },
              i18n: { en: "Severity", "zh-CN": "严重程度", "zh-TW": "嚴重程度", ja: "重要度" },
              role: "badge",
              badgeLabels: {
                critical: { en: "Critical", "zh-CN": "严重", "zh-TW": "嚴重", ja: "緊急" },
                major: { en: "Major", "zh-CN": "重要", "zh-TW": "重要", ja: "重要" },
                minor: { en: "Minor", "zh-CN": "轻微", "zh-TW": "輕微", ja: "軽微" },
              },
            } as never,
            {
              key: "status",
              label: "Status",
              type: "badge",
              badgeTones: {
                investigating: "danger",
                identified: "warning",
                monitoring: "accent",
                resolved: "success",
              },
              i18n: { en: "Status", "zh-CN": "状态", "zh-TW": "狀態", ja: "状態" },
              role: "badge",
              badgeLabels: {
                investigating: {
                  en: "Investigating",
                  "zh-CN": "排查中",
                  "zh-TW": "排查中",
                  ja: "調査中",
                },
                identified: {
                  en: "Identified",
                  "zh-CN": "已定位",
                  "zh-TW": "已定位",
                  ja: "特定済み",
                },
                monitoring: {
                  en: "Monitoring",
                  "zh-CN": "观察中",
                  "zh-TW": "觀察中",
                  ja: "監視中",
                },
                resolved: { en: "Resolved", "zh-CN": "已恢复", "zh-TW": "已恢復", ja: "解決済み" },
              },
            } as never,
            {
              key: "summary",
              label: "Summary",
              searchable: true,
              i18n: { en: "Summary", "zh-CN": "摘要", "zh-TW": "摘要", ja: "概要" },
              role: "subtitle",
            } as never,
            {
              key: "source",
              label: "Source",
              i18n: { en: "Source", "zh-CN": "来源", "zh-TW": "來源", ja: "発生元" },
              role: "meta",
            } as never,
            {
              key: "monitor_slug",
              label: "Monitor",
              i18n: { en: "Monitor", "zh-CN": "关联监控", "zh-TW": "關聯監控", ja: "対象監視" },
              role: "meta",
            } as never,
            {
              key: "started_at",
              label: "Started",
              type: "date",
              i18n: { en: "Started", "zh-CN": "开始时间", "zh-TW": "開始時間", ja: "発生日時" },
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
                  label: "Investigating",
                  value: "investigating",
                  i18n: { en: "Investigating", "zh-CN": "排查中", "zh-TW": "排查中", ja: "調査中" },
                },
                {
                  label: "Identified",
                  value: "identified",
                  i18n: { en: "Identified", "zh-CN": "已定位", "zh-TW": "已定位", ja: "特定済み" },
                },
                {
                  label: "Monitoring",
                  value: "monitoring",
                  i18n: { en: "Monitoring", "zh-CN": "观察中", "zh-TW": "觀察中", ja: "監視中" },
                },
                {
                  label: "Resolved",
                  value: "resolved",
                  i18n: { en: "Resolved", "zh-CN": "已恢复", "zh-TW": "已恢復", ja: "解決済み" },
                },
              ],
            } as never,
            {
              key: "severity",
              label: "Severity",
              i18n: { en: "Severity", "zh-CN": "严重程度", "zh-TW": "嚴重程度", ja: "重要度" },
              options: [
                {
                  label: "Critical",
                  value: "critical",
                  i18n: { en: "Critical", "zh-CN": "严重", "zh-TW": "嚴重", ja: "緊急" },
                },
                {
                  label: "Major",
                  value: "major",
                  i18n: { en: "Major", "zh-CN": "重要", "zh-TW": "重要", ja: "重要" },
                },
                {
                  label: "Minor",
                  value: "minor",
                  i18n: { en: "Minor", "zh-CN": "轻微", "zh-TW": "輕微", ja: "軽微" },
                },
              ],
            } as never,
          ],
          form: {
            fields: [
              {
                key: "title",
                label: "Title",
                type: "string",
                required: true,
                i18n: {
                  en: { label: "Title", placeholder: "API latency spike" },
                  "zh-CN": { label: "标题", placeholder: "接口响应超时" },
                  "zh-TW": { label: "標題", placeholder: "介面回應逾時" },
                  ja: { label: "タイトル", placeholder: "API レイテンシ上昇" },
                },
              },
              {
                key: "severity",
                label: "Severity",
                type: "select",
                defaultValue: "major",
                i18n: {
                  en: { label: "Severity" },
                  "zh-CN": { label: "严重程度" },
                  "zh-TW": { label: "嚴重程度" },
                  ja: { label: "重要度" },
                },
                options: [
                  {
                    label: "Critical",
                    value: "critical",
                    i18n: { en: "Critical", "zh-CN": "严重", "zh-TW": "嚴重", ja: "緊急" },
                  },
                  {
                    label: "Major",
                    value: "major",
                    i18n: { en: "Major", "zh-CN": "重要", "zh-TW": "重要", ja: "重要" },
                  },
                  {
                    label: "Minor",
                    value: "minor",
                    i18n: { en: "Minor", "zh-CN": "轻微", "zh-TW": "輕微", ja: "軽微" },
                  },
                ] as never,
              },
              {
                key: "status",
                label: "Status",
                type: "select",
                defaultValue: "investigating",
                i18n: {
                  en: { label: "Status" },
                  "zh-CN": { label: "当前状态" },
                  "zh-TW": { label: "目前狀態" },
                  ja: { label: "ステータス" },
                },
                options: [
                  {
                    label: "Investigating",
                    value: "investigating",
                    i18n: {
                      en: "Investigating",
                      "zh-CN": "排查中",
                      "zh-TW": "排查中",
                      ja: "調査中",
                    },
                  },
                  {
                    label: "Identified",
                    value: "identified",
                    i18n: {
                      en: "Identified",
                      "zh-CN": "已定位",
                      "zh-TW": "已定位",
                      ja: "特定済み",
                    },
                  },
                  {
                    label: "Monitoring",
                    value: "monitoring",
                    i18n: { en: "Monitoring", "zh-CN": "观察中", "zh-TW": "觀察中", ja: "監視中" },
                  },
                  {
                    label: "Resolved",
                    value: "resolved",
                    i18n: { en: "Resolved", "zh-CN": "已恢复", "zh-TW": "已恢復", ja: "解決済み" },
                  },
                ] as never,
              },
              {
                key: "summary",
                label: "Summary",
                type: "textarea",
                i18n: {
                  en: { label: "Summary", placeholder: "Describe impact and current progress…" },
                  "zh-CN": { label: "事件描述", placeholder: "描述故障影响范围与当前进展…" },
                  "zh-TW": { label: "事件描述", placeholder: "描述故障影響範圍與目前進展…" },
                  ja: { label: "概要", placeholder: "影響範囲と対応状況を記入…" },
                },
              },
              {
                key: "monitor_slug",
                label: "Monitor Slug",
                type: "string",
                section: "advanced",
                i18n: {
                  en: { label: "Linked Monitor Slug" },
                  "zh-CN": { label: "关联监控标识" },
                  "zh-TW": { label: "關聯監控識別碼" },
                  ja: { label: "関連監視スラッグ" },
                },
              } as never,
              {
                key: "source",
                label: "Source",
                type: "string",
                defaultValue: "manual",
                section: "advanced",
                i18n: {
                  en: { label: "Source" },
                  "zh-CN": { label: "事件来源" },
                  "zh-TW": { label: "事件來源" },
                  ja: { label: "発生元" },
                },
              } as never,
              {
                key: "reporter_email",
                label: "Reporter Email",
                type: "string",
                section: "advanced",
                i18n: {
                  en: { label: "Reporter Email" },
                  "zh-CN": { label: "报告人邮箱" },
                  "zh-TW": { label: "回報者信箱" },
                  ja: { label: "報告者メール" },
                },
              } as never,
            ],
          },
          actions: [
            {
              id: "acknowledge",
              label: "Acknowledge",
              scope: "both",
              async handler({ ids, db }) {
                if (ids.length === 0) return { updated: 0 };
                const nowIso = new Date().toISOString();
                for (const chunk of chunkArray(ids, 80)) {
                  const placeholders = chunk.map(() => "?").join(", ");
                  await db.exec(
                    `UPDATE status_incidents SET status = 'identified', updated_at = ? WHERE id IN (${placeholders}) AND status = 'investigating'`,
                    [nowIso, ...chunk],
                  );
                }
                return { updated: ids.length };
              },
            },
            {
              id: "resolve",
              label: "Resolve",
              scope: "both",
              confirm: "Mark the selected incident(s) as resolved?",
              async handler({ ids }) {
                let updated = 0;
                for (const rawId of ids) {
                  const res = await resolveIncidentById(
                    dbSvc.raw,
                    Number(rawId),
                    "Marked resolved from admin console.",
                  );
                  if (res) {
                    updated += 1;
                    await emitIncidentResolved(res);
                  }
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
          name: "list_incidents",
          description: "List recent service incidents and their current status.",
          inputSchema: { type: "object", properties: {} },
          mutating: false,
          async execute(_args, execCtx) {
            const res = await execCtx.rawDb
              .prepare("SELECT * FROM status_incidents ORDER BY started_at DESC, id DESC LIMIT 50")
              .all();
            return { data: { items: res.results ?? [] } };
          },
        }),
      );
      mcpCtx.onDispose(
        mcp.registerTool({
          name: "create_incident",
          description: "Open a new incident manually.",
          inputSchema: {
            type: "object",
            properties: {
              title: { type: "string" },
              severity: { type: "string", enum: ["critical", "major", "minor"] },
              summary: { type: "string" },
              monitorSlug: { type: "string" },
            },
            required: ["title"],
          },
          mutating: true,
          anyPermissions: ["site:manage"],
          async execute(args) {
            const title = String(args.title ?? "").trim();
            if (!title) return { data: { error: "Title is required" }, isError: true };
            const severity = String(args.severity ?? "major");
            const summary = String(args.summary ?? title);
            const monitorSlug =
              typeof args.monitorSlug === "string" && args.monitorSlug.trim()
                ? args.monitorSlug.trim()
                : null;
            const opened = await openIncident(dbSvc.raw, {
              title,
              severity,
              source: "mcp",
              monitorSlug,
              summary,
              message: "Opened via MCP tool.",
            });
            await settingsSvc.bumpCacheEpoch();
            await emitIncidentOpened(opened);
            return { data: opened, mutated: true };
          },
        }),
      );
      mcpCtx.onDispose(
        mcp.registerTool({
          name: "resolve_incident",
          description: "Resolve an active incident by ID.",
          inputSchema: {
            type: "object",
            properties: {
              id: { type: "integer" },
              message: { type: "string" },
            },
            required: ["id"],
          },
          mutating: true,
          anyPermissions: ["site:manage"],
          async execute(args) {
            const id = Number(args.id);
            const msg = String(args.message ?? "Resolved via MCP tool.").trim();
            const resolved = await resolveIncidentById(dbSvc.raw, id, msg);
            if (!resolved) {
              return { data: { error: `Active incident #${id} not found` }, isError: true };
            }
            await settingsSvc.bumpCacheEpoch();
            await emitIncidentResolved(resolved);
            return { data: resolved, mutated: true };
          },
        }),
      );
    });
  },
});

export default incidentsServerPlugin;
