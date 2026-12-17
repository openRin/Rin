import { v } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { NotifierService, PluginConfigField } from "@openrin/plugin-kernel/server";
import type { RinEnv, ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { cacheScopeMiddleware } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { parseIdParam, safeJsonParse } from "@openrin/server/utils";
import {
  dispatchSingleChannelNotification,
  getSamplePayloadForEvent,
  type NotificationChannelRow,
} from "./dispatcher.ts";
import type { ChannelTemplatesConfig } from "./templates.ts";

const ChannelUpsertSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  providerId: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
  enabled: v.optional(v.boolean()),
  events: v.optional(v.array(v.string())),
  config: v.optional(v.record(v.string(), v.unknown())),
  templates: v.optional(v.record(v.string(), v.unknown())),
});

const ChannelTestSchema = v.object({
  event: v.optional(v.string()),
});

function collectSecretKeys(
  fields: readonly PluginConfigField[],
  out = new Set<string>(),
): Set<string> {
  for (const field of fields) {
    if (field.type === "secret") out.add(field.key);
    if ("fields" in field && field.fields) collectSecretKeys(field.fields, out);
  }
  return out;
}

function maskChannelRow(row: NotificationChannelRow, secretKeys: ReadonlySet<string>) {
  const rawConfig = safeJsonParse<Record<string, unknown>>(row.config_json, {});
  const config: Record<string, unknown> = {};
  const setSecrets: string[] = [];
  for (const [key, val] of Object.entries(rawConfig)) {
    if (secretKeys.has(key)) {
      if (typeof val === "string" && val.trim().length > 0) {
        setSecrets.push(key);
      }
      config[key] = "";
    } else {
      config[key] = val;
    }
  }
  return {
    id: row.id,
    name: row.name,
    providerId: row.provider_id,
    enabled: row.enabled === 1,
    events: safeJsonParse<string[]>(row.events_json, ["*"]),
    config,
    setSecrets,
    templates: safeJsonParse<ChannelTemplatesConfig>(row.templates_json, {}),
    lastStatus: row.last_status,
    lastError: row.last_error,
    lastSentAt: row.last_sent_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mergeSecretConfig(
  prevConfig: Record<string, unknown>,
  nextConfig: Record<string, unknown>,
  secretKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...nextConfig };
  for (const key of secretKeys) {
    const incoming = merged[key];
    if (typeof incoming !== "string" || incoming.trim().length === 0) {
      if (typeof prevConfig[key] === "string" && prevConfig[key]) {
        merged[key] = prevConfig[key];
      } else {
        merged[key] = "";
      }
    } else {
      merged[key] = incoming.trim();
    }
  }
  return merged;
}

export function createNotificationsRoutes(notifier: NotifierService) {
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));
  app.use("*", cacheScopeMiddleware("none"));

  app.get("/meta", async (c) => {
    const providers = notifier.listProviders?.() ?? [];
    const envRecord = c.env as unknown as Record<string, unknown>;
    const providerDtos = await Promise.all(
      providers.map(async (p) => ({
        id: p.id,
        name: p.name,
        description: p.description ?? "",
        category: p.category,
        i18n: p.i18n,
        supportsSubject: Boolean(p.supportsSubject),
        supportsHtml: Boolean(p.supportsHtml),
        configSchema: p.configSchema,
        runtimeStatus: p.getRuntimeStatus
          ? await Promise.resolve(p.getRuntimeStatus(envRecord)).catch(() => ({ available: false }))
          : { available: true },
      })),
    );
    const events = (notifier.listEvents?.() ?? []).map((e) => ({
      id: e.id,
      name: e.name,
      description: e.description ?? "",
      i18n: e.i18n,
      variables: e.variables ?? [],
    }));
    return c.json({ providers: providerDtos, events });
  });

  app.get("/channels", async (c) => {
    const rawDb = c.get("rawDb");
    const res = await rawDb
      .prepare(
        "SELECT id, name, provider_id, enabled, events_json, config_json, templates_json, last_status, last_error, last_sent_at, created_at, updated_at FROM notification_channels ORDER BY id ASC",
      )
      .all<NotificationChannelRow>();
    const providers = new Map((notifier.listProviders?.() ?? []).map((p) => [p.id, p]));
    const items = (res.results ?? []).map((row) => {
      const provider = providers.get(row.provider_id);
      const secretKeys = provider ? collectSecretKeys(provider.configSchema) : new Set<string>();
      return maskChannelRow(row, secretKeys);
    });
    return c.json({ items });
  });

  app.post(
    "/channels",
    validateJson(ChannelUpsertSchema, "notifications.invalidPayload"),
    async (c) => {
      const rawDb = c.get("rawDb");
      const input = c.req.valid<{
        name: string;
        providerId: string;
        enabled?: boolean;
        events?: string[];
        config?: Record<string, unknown>;
        templates?: Record<string, unknown>;
      }>("json");

      const provider = (notifier.listProviders?.() ?? []).find((p) => p.id === input.providerId);
      if (!provider) {
        throw new AppError("VALIDATION_ERROR", 400, "notifications.unknownProvider");
      }

      const events = input.events && input.events.length > 0 ? [...new Set(input.events)] : ["*"];
      const nowIso = new Date().toISOString();
      const inserted = await rawDb
        .prepare(
          "INSERT INTO notification_channels (name, provider_id, enabled, events_json, config_json, templates_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
        )
        .bind(
          input.name,
          input.providerId,
          input.enabled === false ? 0 : 1,
          JSON.stringify(events),
          JSON.stringify(input.config ?? {}),
          JSON.stringify(input.templates ?? {}),
          nowIso,
          nowIso,
        )
        .first<NotificationChannelRow>();

      const secretKeys = collectSecretKeys(provider.configSchema);
      return c.json({ item: maskChannelRow(inserted!, secretKeys) }, 201);
    },
  );

  app.put(
    "/channels/:id",
    validateJson(ChannelUpsertSchema, "notifications.invalidPayload"),
    async (c) => {
      const id = parseIdParam(c, "id", "notifications.invalidId");
      const rawDb = c.get("rawDb");
      const existing = await rawDb
        .prepare("SELECT * FROM notification_channels WHERE id = ?")
        .bind(id)
        .first<NotificationChannelRow>();
      if (!existing) {
        throw new AppError("NOT_FOUND", 404, "notifications.notFound");
      }

      const input = c.req.valid<{
        name: string;
        providerId: string;
        enabled?: boolean;
        events?: string[];
        config?: Record<string, unknown>;
        templates?: Record<string, unknown>;
      }>("json");

      const provider = (notifier.listProviders?.() ?? []).find((p) => p.id === input.providerId);
      if (!provider) {
        throw new AppError("VALIDATION_ERROR", 400, "notifications.unknownProvider");
      }

      const secretKeys = collectSecretKeys(provider.configSchema);
      const prevConfig = safeJsonParse<Record<string, unknown>>(existing.config_json, {});
      const mergedConfig = mergeSecretConfig(prevConfig, input.config ?? {}, secretKeys);
      const events = input.events && input.events.length > 0 ? [...new Set(input.events)] : ["*"];
      const nowIso = new Date().toISOString();

      const updated = await rawDb
        .prepare(
          "UPDATE notification_channels SET name = ?, provider_id = ?, enabled = ?, events_json = ?, config_json = ?, templates_json = ?, updated_at = ? WHERE id = ? RETURNING *",
        )
        .bind(
          input.name,
          input.providerId,
          input.enabled === false ? 0 : 1,
          JSON.stringify(events),
          JSON.stringify(mergedConfig),
          JSON.stringify(input.templates ?? {}),
          nowIso,
          id,
        )
        .first<NotificationChannelRow>();

      return c.json({ item: maskChannelRow(updated!, secretKeys) });
    },
  );

  app.patch("/channels/:id/toggle", async (c) => {
    const id = parseIdParam(c, "id", "notifications.invalidId");
    const rawDb = c.get("rawDb");
    const existing = await rawDb
      .prepare("SELECT * FROM notification_channels WHERE id = ?")
      .bind(id)
      .first<NotificationChannelRow>();
    if (!existing) {
      throw new AppError("NOT_FOUND", 404, "notifications.notFound");
    }
    const nextEnabled = existing.enabled === 1 ? 0 : 1;
    const nowIso = new Date().toISOString();
    const updated = await rawDb
      .prepare(
        "UPDATE notification_channels SET enabled = ?, updated_at = ? WHERE id = ? RETURNING *",
      )
      .bind(nextEnabled, nowIso, id)
      .first<NotificationChannelRow>();
    const provider = (notifier.listProviders?.() ?? []).find((p) => p.id === existing.provider_id);
    const secretKeys = provider ? collectSecretKeys(provider.configSchema) : new Set<string>();
    return c.json({ item: maskChannelRow(updated!, secretKeys) });
  });

  app.delete("/channels/:id", async (c) => {
    const id = parseIdParam(c, "id", "notifications.invalidId");
    const rawDb = c.get("rawDb");
    const res = await rawDb
      .prepare("DELETE FROM notification_channels WHERE id = ?")
      .bind(id)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      throw new AppError("NOT_FOUND", 404, "notifications.notFound");
    }
    return c.json({ ok: true });
  });

  app.post(
    "/channels/:id/test",
    validateJson(ChannelTestSchema, "notifications.invalidPayload"),
    async (c) => {
      const id = parseIdParam(c, "id", "notifications.invalidId");
      const input = c.req.valid<{ event?: string }>("json");
      const event = input.event?.trim() || "test.ping";
      const payload = getSamplePayloadForEvent(notifier, event);
      const result = await dispatchSingleChannelNotification(
        c.get("rawDb"),
        c.env as unknown as RinEnv,
        notifier,
        id,
        event,
        payload,
        { allowDisabled: true },
      );
      return c.json({ result });
    },
  );

  return app;
}
