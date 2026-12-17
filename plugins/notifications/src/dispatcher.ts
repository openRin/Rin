import type { RinD1Database } from "@openrin/contracts";
import { isMissingTableError, readSetting, SETTING_KEYS } from "@openrin/core";
import type {
  NotificationProviderDefinition,
  NotificationSendResult,
  NotifierService,
} from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import type { StoredWebhookConfig } from "@openrin/server/settings-store";
import { safeJsonParse } from "@openrin/server/utils";
import { BUILTIN_NOTIFICATION_EVENTS } from "./events.ts";
import { type ChannelTemplatesConfig, renderNotificationTemplate } from "./templates.ts";
import { dispatchWebhook } from "./webhook.ts";

export interface NotificationChannelRow {
  id: number;
  name: string;
  provider_id: string;
  enabled: number;
  events_json: string;
  config_json: string;
  templates_json: string;
  last_status: string | null;
  last_error: string | null;
  last_sent_at: string | null;
  created_at: string;
  updated_at: string;
}

const FANOUT_THRESHOLD = 5;

async function readSiteMeta(
  db: D1Database,
  env: RinEnv,
): Promise<{ siteName: string; siteOrigin: string }> {
  const siteName = await readSetting<string>(db, SETTING_KEYS.SITE_NAME, "Rin");
  const siteOrigin = String(env.SITE_ORIGIN ?? "").trim();
  return { siteName, siteOrigin };
}

function matchesEvent(events: readonly string[], event: string): boolean {
  return events.includes("*") || events.includes(event);
}

async function deliverToChannel(
  db: D1Database,
  env: RinEnv,
  provider: NotificationProviderDefinition,
  row: NotificationChannelRow,
  event: string,
  payload: Record<string, unknown>,
  siteMeta: { siteName: string; siteOrigin: string },
): Promise<NotificationSendResult> {
  const channelConfig = safeJsonParse<Record<string, unknown>>(row.config_json, {});
  const templates = safeJsonParse<ChannelTemplatesConfig>(row.templates_json, {});
  const rendered = renderNotificationTemplate({
    event,
    payload,
    templates,
    siteName: siteMeta.siteName,
    siteOrigin: siteMeta.siteOrigin,
    category: provider.category,
  });

  try {
    return await provider.send({
      event,
      payload,
      channelConfig,
      rendered,
      env: env as unknown as Record<string, unknown>,
      db: db as unknown as RinD1Database,
      siteName: siteMeta.siteName,
      siteOrigin: siteMeta.siteOrigin,
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Provider send failed",
    };
  }
}

async function recordChannelStatusBatch(
  db: D1Database,
  updates: Array<{ id: number; result: NotificationSendResult }>,
): Promise<void> {
  if (updates.length === 0) return;
  const nowIso = new Date().toISOString();
  const stmts = updates.map(({ id, result }) =>
    db
      .prepare(
        "UPDATE notification_channels SET last_status = ?, last_error = ?, last_sent_at = ? WHERE id = ?",
      )
      .bind(
        result.ok ? "ok" : "error",
        result.ok ? null : (result.error ?? "Delivery failed").slice(0, 300),
        nowIso,
        id,
      ),
  );
  if (stmts.length === 1) {
    await stmts[0]!.run().catch(() => {});
  } else {
    await db.batch(stmts).catch(() => {});
  }
}

export async function dispatchNotificationEvent(
  db: D1Database,
  env: RinEnv,
  notifier: NotifierService,
  event: string,
  payload: Record<string, unknown>,
): Promise<void> {
  let rows: NotificationChannelRow[] = [];
  try {
    const res = await db
      .prepare(
        "SELECT id, name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, last_sent_at, created_at, updated_at FROM notification_channels WHERE enabled = 1 ORDER BY id ASC",
      )
      .all<NotificationChannelRow>();
    rows = res.results ?? [];
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
  }

  const hasEnabledWebhook = rows.some((r) => r.provider_id === "webhook");
  if (!hasEnabledWebhook) {
    const legacyWebhook = await readSetting<StoredWebhookConfig>(db, SETTING_KEYS.WEBHOOK_CONFIG, {
      url: "",
      secret: "",
    });
    if (legacyWebhook.url) {
      await dispatchWebhook(legacyWebhook, event, payload);
    }
  }

  const providers = new Map((notifier.listProviders?.() ?? []).map((p) => [p.id, p]));
  const matching = rows.filter((row) => {
    if (!providers.has(row.provider_id)) return false;
    const events = safeJsonParse<string[]>(row.events_json, ["*"]);
    return matchesEvent(events, event);
  });
  if (matching.length === 0) return;

  const queue = resolveTaskQueue(env);
  if (matching.length > FANOUT_THRESHOLD && queue) {
    await queue.binding.sendBatch(
      matching.map((row) => ({
        body: {
          type: "notifications:send-channel",
          data: { channelId: row.id, event, payload },
        },
      })),
    );
    return;
  }

  const siteMeta = await readSiteMeta(db, env);
  const outcomes = await Promise.all(
    matching.map(async (row) => {
      const provider = providers.get(row.provider_id)!;
      const result = await deliverToChannel(db, env, provider, row, event, payload, siteMeta);
      return { id: row.id, result };
    }),
  );
  await recordChannelStatusBatch(db, outcomes);
}

export async function dispatchSingleChannelNotification(
  db: D1Database,
  env: RinEnv,
  notifier: NotifierService,
  channelId: number,
  event: string,
  payload: Record<string, unknown>,
  options?: { allowDisabled?: boolean },
): Promise<NotificationSendResult> {
  const row = await db
    .prepare(
      "SELECT id, name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, last_sent_at, created_at, updated_at FROM notification_channels WHERE id = ?",
    )
    .bind(channelId)
    .first<NotificationChannelRow>();
  if (!row) {
    return { ok: false, error: "Channel not found" };
  }
  if (!options?.allowDisabled && row.enabled !== 1) {
    return { ok: false, error: "Channel is disabled" };
  }
  const provider = (notifier.listProviders?.() ?? []).find((p) => p.id === row.provider_id);
  if (!provider) {
    return { ok: false, error: `Unknown provider: ${row.provider_id}` };
  }
  const siteMeta = await readSiteMeta(db, env);
  const result = await deliverToChannel(db, env, provider, row, event, payload, siteMeta);
  await recordChannelStatusBatch(db, [{ id: row.id, result }]);
  return result;
}

export function getSamplePayloadForEvent(
  notifier: NotifierService,
  eventId: string,
): Record<string, unknown> {
  const all = notifier.listEvents?.() ?? BUILTIN_NOTIFICATION_EVENTS;
  const found =
    all.find((e) => e.id === eventId) ??
    BUILTIN_NOTIFICATION_EVENTS.find((e) => e.id === "test.ping");
  return found?.samplePayload ?? { message: "Test notification from Rin" };
}
