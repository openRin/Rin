import type { RinD1Database } from "@openrin/contracts";
import { isMissingTableError } from "@openrin/core/fast-reader";
import { chunkArray } from "@openrin/db";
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
  inject: { required: ["router", "db", "settings"], optional: ["email", "mcp", "resources"] },
  apply(ctx) {
    const router = ctx.require("router");
    const dbSvc = ctx.require("db");
    const settingsSvc = ctx.require("settings");

    ctx.onDispose(router.route("/v1/incidents", createPublicIncidentRoutes()));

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
        await ctx.emit.parallel("incident:opened", opened);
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
          await ctx.emit.parallel("incident:resolved", resolved);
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
          await ctx.emit.parallel("incident:opened", opened);
        }),
      );
    });

    ctx.inject(["resources"], (resCtx) => {
      const resources = resCtx.require("resources") as ResourceRuntimeService;
      resCtx.onDispose(
        resources.register("incidents", {
          id: "events",
          label: "Incidents",
          icon: "alert-triangle",
          navOrder: 20,
          permission: "site:manage",
          source: {
            kind: "d1-table",
            table: "status_incidents",
            defaultSort: { field: "id", dir: "desc" },
          },
          columns: [
            { key: "title", label: "Title", searchable: true, sortable: true },
            {
              key: "severity",
              label: "Severity",
              type: "badge",
              badgeTones: { critical: "danger", major: "warning", minor: "muted" },
            },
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
            },
            { key: "source", label: "Source", type: "badge", badgeTones: { email: "accent" } },
            { key: "monitor_slug", label: "Monitor" },
          ],
          filters: [
            {
              key: "status",
              label: "Status",
              options: [
                { label: "Investigating", value: "investigating" },
                { label: "Identified", value: "identified" },
                { label: "Monitoring", value: "monitoring" },
                { label: "Resolved", value: "resolved" },
              ],
            },
            {
              key: "severity",
              label: "Severity",
              options: [
                { label: "Critical", value: "critical" },
                { label: "Major", value: "major" },
                { label: "Minor", value: "minor" },
              ],
            },
          ],
          form: {
            fields: [
              { key: "title", label: "Title", type: "string", required: true },
              {
                key: "severity",
                label: "Severity",
                type: "select",
                defaultValue: "major",
                options: [
                  { label: "Critical", value: "critical" },
                  { label: "Major", value: "major" },
                  { label: "Minor", value: "minor" },
                ],
              },
              {
                key: "status",
                label: "Status",
                type: "select",
                defaultValue: "investigating",
                options: [
                  { label: "Investigating", value: "investigating" },
                  { label: "Identified", value: "identified" },
                  { label: "Monitoring", value: "monitoring" },
                  { label: "Resolved", value: "resolved" },
                ],
              },
              { key: "monitor_slug", label: "Monitor Slug", type: "string" },
              { key: "summary", label: "Summary", type: "textarea" },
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
                return { updated: ids.length, message: `Acknowledged ${ids.length} incident(s)` };
              },
            },
            {
              id: "resolve",
              label: "Resolve",
              scope: "both",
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
                    await ctx.emit.parallel("incident:resolved", res);
                  }
                }
                return { updated, message: `Resolved ${updated} incident(s)` };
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
            await ctx.emit.parallel("incident:opened", opened);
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
            await ctx.emit.parallel("incident:resolved", resolved);
            return { data: resolved, mutated: true };
          },
        }),
      );
    });
  },
});

export default incidentsServerPlugin;
