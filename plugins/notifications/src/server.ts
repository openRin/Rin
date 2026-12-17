import { SETTING_KEYS } from "@openrin/core";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { createJsonSettingsSection } from "@openrin/server/settings";
import { DEFAULT_WEBHOOK_CONFIG, type StoredWebhookConfig } from "@openrin/server/settings-store";
import { dispatchNotificationEvent, dispatchSingleChannelNotification } from "./dispatcher.ts";
import { BUILTIN_NOTIFICATION_EVENTS } from "./events.ts";
import { NOTIFICATIONS_MIGRATIONS } from "./migrations.ts";
import { cloudflareEmailProvider } from "./providers/cloudflare-email.ts";
import { resendEmailProvider } from "./providers/resend.ts";
import { webhookProvider } from "./providers/webhook.ts";

export { NOTIFICATIONS_MIGRATIONS };

const webhookSettingsSection = createJsonSettingsSection<StoredWebhookConfig>({
  id: "webhook",
  key: SETTING_KEYS.WEBHOOK_CONFIG,
  defaults: DEFAULT_WEBHOOK_CONFIG,
  secretField: "secret",
  toAdmin(stored) {
    return {
      url: stored.url,
      hasSecret: Boolean(stored.secret),
    };
  },
  fromInput(input) {
    return {
      url: String(input.url ?? "").trim(),
      secret: String(input.secret ?? "").trim(),
    };
  },
});

export const notificationsServerPlugin = defineServerPlugin({
  id: "notifications",
  name: "Notifications",
  description:
    "Unified notification hub supporting Webhook, Resend, Cloudflare Email, and plugin channels",
  defaultEnabled: true,
  ownedTables: ["notification_channels"],
  migrations: NOTIFICATIONS_MIGRATIONS,
  inject: { required: ["router", "notifier"], optional: ["queue"] },
  apply(ctx) {
    const router = ctx.require("router");
    const notifier = ctx.require("notifier");

    for (const provider of [webhookProvider, resendEmailProvider, cloudflareEmailProvider]) {
      const disposer = notifier.registerProvider?.(provider);
      if (disposer) ctx.onDispose(disposer);
    }

    for (const eventDef of BUILTIN_NOTIFICATION_EVENTS) {
      const disposer = notifier.registerEvent?.(eventDef);
      if (disposer) ctx.onDispose(disposer);
    }

    const dispatcherDisposer = notifier.setDispatcher?.(async (event, payload) => {
      await notifier.enqueue?.(event, payload);
    });
    if (dispatcherDisposer) ctx.onDispose(dispatcherDisposer);

    ctx.onDispose(
      router.lazy("/v1/admin/notifications", () =>
        import("./routes.ts").then((m) => m.createNotificationsRoutes(notifier)),
      ),
    );

    ctx.on("admin:settings-sections", (sections) => [...sections, webhookSettingsSection]);

    ctx.on("entry:after-publish", async (payload) => {
      await notifier.enqueue?.("entry.published", {
        entryId: payload.entryId,
        slug: payload.slug,
        title: payload.slug,
        type: payload.type,
        status: "published",
      });
    });

    ctx.inject(["queue"], (qPluginCtx) => {
      const queue = qPluginCtx.require("queue");
      qPluginCtx.onDispose(
        queue.register("notifications:dispatch", async (data, qCtx) => {
          const event = typeof data.event === "string" ? data.event : "rin.event";
          const payload =
            data.payload && typeof data.payload === "object"
              ? (data.payload as Record<string, unknown>)
              : {};
          await dispatchNotificationEvent(
            qCtx.db as unknown as D1Database,
            qCtx.env as unknown as RinEnv,
            notifier,
            event,
            payload,
          );
        }),
      );
      qPluginCtx.onDispose(
        queue.register("notifications:send-channel", async (data, qCtx) => {
          const channelId = Number(data.channelId);
          const event = typeof data.event === "string" ? data.event : "rin.event";
          const payload =
            data.payload && typeof data.payload === "object"
              ? (data.payload as Record<string, unknown>)
              : {};
          if (Number.isFinite(channelId) && channelId > 0) {
            await dispatchSingleChannelNotification(
              qCtx.db as unknown as D1Database,
              qCtx.env as unknown as RinEnv,
              notifier,
              channelId,
              event,
              payload,
            );
          }
        }),
      );
    });
  },
});

export default notificationsServerPlugin;
