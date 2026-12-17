import type { RinD1Database } from "@openrin/contracts";
import type { ResourceRuntimeService } from "@openrin/edge-core/resources";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { ALERT_WEBHOOKS_MIGRATIONS } from "./migrations.ts";

export { ALERT_WEBHOOKS_MIGRATIONS };

interface AlertChannelRow {
  id: number;
  name: string;
  webhook_url: string;
  secret: string;
  events: string;
  enabled: number;
}

const encoder = new TextEncoder();

async function signPayload(secret: string, bodyText: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(bodyText));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256=${hex}`;
}

async function deliverWebhook(
  db: RinD1Database,
  channel: AlertChannelRow,
  eventType: string,
  payload: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: "delivered" | "failed"; httpStatus: number | null; error: string | null }> {
  const bodyText = JSON.stringify({
    event: eventType,
    timestamp: new Date().toISOString(),
    data: payload,
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Rin-Event": eventType,
  };
  if (channel.secret) {
    headers["X-Rin-Signature-256"] = await signPayload(channel.secret, bodyText);
  }

  let status: "delivered" | "failed" = "failed";
  let httpStatus: number | null = null;
  let error: string | null = null;

  try {
    const res = await fetchImpl(channel.webhook_url, {
      method: "POST",
      headers,
      body: bodyText,
      signal: AbortSignal.timeout(5000),
    });
    await res.body?.cancel().catch(() => {});
    httpStatus = res.status;
    if (res.ok) {
      status = "delivered";
    } else {
      error = `HTTP ${res.status}`;
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  await db
    .prepare(
      "INSERT INTO alert_deliveries (channel_id, event_type, status, http_status, error) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(channel.id, eventType, status, httpStatus, error)
    .run();

  return { status, httpStatus, error };
}

function channelMatchesEvent(channel: AlertChannelRow, eventType: string): boolean {
  const list = channel.events
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length === 0 || list.includes(eventType);
}

export const alertWebhooksServerPlugin = defineServerPlugin({
  id: "alert-webhooks",
  name: "Alert Webhooks",
  description: "Decoupled HMAC-signed webhook delivery and audit log for incident events",
  defaultEnabled: true,
  ownedTables: ["alert_channels", "alert_deliveries"],
  migrations: ALERT_WEBHOOKS_MIGRATIONS,
  inject: { required: ["db"], optional: ["queue", "resources"] },
  apply(ctx) {
    const dbSvc = ctx.require("db");

    const dispatchIncidentEvent = async (eventType: string, payload: unknown) => {
      const res = await dbSvc.raw
        .prepare("SELECT * FROM alert_channels WHERE enabled = 1 ORDER BY id ASC")
        .all<AlertChannelRow>();
      const channels = (res.results ?? []).filter((ch) => channelMatchesEvent(ch, eventType));
      const queue = ctx.service("queue");
      for (const channel of channels) {
        if (queue) {
          try {
            await queue.enqueue({}, undefined, {
              type: "alert-webhooks:deliver",
              data: { channelId: channel.id, eventType, payload },
            });
            continue;
          } catch {
            // Fall back to direct delivery when TASK_QUEUE is not bound
          }
        }
        await deliverWebhook(dbSvc.raw, channel, eventType, payload);
      }
    };

    ctx.on("incident:opened", (payload) => dispatchIncidentEvent("incident:opened", payload));
    ctx.on("incident:resolved", (payload) => dispatchIncidentEvent("incident:resolved", payload));

    ctx.inject(["queue"], (qCtx) => {
      const queue = qCtx.require("queue");
      qCtx.onDispose(
        queue.register("alert-webhooks:deliver", async (data, taskCtx) => {
          const channelId = Number(data.channelId);
          const eventType = String(data.eventType ?? "incident:opened");
          if (!Number.isInteger(channelId) || channelId <= 0) return;
          const channel = await taskCtx.db
            .prepare("SELECT * FROM alert_channels WHERE id = ? AND enabled = 1 LIMIT 1")
            .bind(channelId)
            .first<AlertChannelRow>();
          if (!channel) return;
          await deliverWebhook(taskCtx.db, channel, eventType, data.payload ?? {});
        }),
      );
    });

    ctx.inject(["resources"], (resCtx) => {
      const resources = resCtx.require("resources") as ResourceRuntimeService;
      resCtx.onDispose(
        resources.register("alert-webhooks", {
          id: "channels",
          label: "Alert Channels",
          icon: "bell",
          navOrder: 30,
          permission: "site:manage",
          source: {
            kind: "d1-table",
            table: "alert_channels",
            defaultSort: { field: "id", dir: "asc" },
          },
          columns: [
            { key: "name", label: "Name", searchable: true, sortable: true },
            { key: "webhook_url", label: "Webhook URL", type: "url", searchable: true },
            { key: "events", label: "Events" },
            { key: "enabled", label: "Enabled", type: "boolean" },
          ],
          form: {
            fields: [
              { key: "name", label: "Channel Name", type: "string", required: true },
              { key: "webhook_url", label: "Webhook URL", type: "url", required: true },
              { key: "secret", label: "Signing Secret", type: "string" },
              {
                key: "events",
                label: "Subscribed Events (comma-separated)",
                type: "string",
                defaultValue: "incident:opened,incident:resolved",
              },
              { key: "enabled", label: "Enabled (1 or 0)", type: "number", defaultValue: 1 },
            ],
          },
          actions: [
            {
              id: "send-test",
              label: "Send Test",
              scope: "row",
              async handler({ ids }) {
                let delivered = 0;
                for (const rawId of ids) {
                  const channel = await dbSvc.raw
                    .prepare("SELECT * FROM alert_channels WHERE id = ? LIMIT 1")
                    .bind(Number(rawId))
                    .first<AlertChannelRow>();
                  if (!channel) continue;
                  const res = await deliverWebhook(dbSvc.raw, channel, "alert:test", {
                    message: "Test notification from Edge Status",
                  });
                  if (res.status === "delivered") delivered += 1;
                }
                return {
                  updated: delivered,
                  message: `Delivered ${delivered}/${ids.length} test(s)`,
                };
              },
            },
          ],
        }),
      );
      resCtx.onDispose(
        resources.register("alert-webhooks", {
          id: "deliveries",
          label: "Alert Deliveries",
          icon: "radio",
          navOrder: 35,
          permission: "site:manage",
          source: {
            kind: "d1-table",
            table: "alert_deliveries",
            defaultSort: { field: "id", dir: "desc" },
          },
          columns: [
            { key: "channel_id", label: "Channel ID", type: "number" },
            { key: "event_type", label: "Event", searchable: true },
            {
              key: "status",
              label: "Status",
              type: "badge",
              badgeTones: { delivered: "success", failed: "danger" },
            },
            { key: "http_status", label: "HTTP", type: "number" },
            { key: "error", label: "Error" },
            { key: "created_at", label: "At", type: "date" },
          ],
          form: {
            create: false,
            edit: false,
            delete: true,
            fields: [],
          },
        }),
      );
    });
  },
});

export default alertWebhooksServerPlugin;
