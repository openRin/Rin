import type { RinD1Database } from "@openrin/contracts";
import { dispatchWebhook, readSetting, SETTING_KEYS } from "@openrin/core";
import type { InboundEmailMessage } from "@openrin/plugin-kernel/server";
import { normalizePrimaryD1Env } from "./cf-bindings.ts";
import type { RinEnv, ServerEnv } from "./env.ts";
import { invalidateIsolateCache } from "./isolate-cache.ts";
import {
  type AotPluginDispatch,
  type RegisteredServerPluginEntry,
  ServerPluginHost,
} from "./plugin-host.ts";
import { Router } from "./router.ts";
import type { StoredWebhookConfig } from "./settings-store.ts";
import type { BackgroundTaskPayload } from "./task-queue.ts";

async function readCacheEpoch(db: D1Database): Promise<number> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.CACHE_EPOCH)
      .first<{ value_json?: string }>();
    const parsed = row?.value_json ? Number(JSON.parse(row.value_json)) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export interface HandleScheduledResult {
  invalidated: boolean;
  cacheEpoch?: number;
}

function createBackgroundHost(
  db: D1Database,
  plugins: readonly RegisteredServerPluginEntry[] = [],
  staticLockedIds: readonly string[] = [],
  aotDispatch?: AotPluginDispatch,
): ServerPluginHost {
  const dummyApp = new Router<ServerEnv>();
  return new ServerPluginHost(dummyApp, db, plugins, staticLockedIds, aotDispatch);
}

export async function handleScheduled(
  controller: ScheduledController,
  env: RinEnv,
  ctx: ExecutionContext,
  communityPlugins: readonly RegisteredServerPluginEntry[] = [],
  staticLockedIds: readonly string[] = [],
  existingHost?: ServerPluginHost,
  aotDispatch?: AotPluginDispatch,
): Promise<HandleScheduledResult> {
  const resolvedEnv = normalizePrimaryD1Env(env);
  const db = resolvedEnv.DB;
  if (!db) {
    return { invalidated: false };
  }
  const epochBefore = await readCacheEpoch(db);

  const host =
    existingHost ?? createBackgroundHost(db, communityPlugins, staticLockedIds, aotDispatch);
  await host.reconcileForCron(resolvedEnv, db);
  await host.runCronAll({
    db: db as unknown as RinD1Database,
    env: resolvedEnv as unknown as Record<string, unknown>,
    controller,
    execCtx: ctx,
  });

  const epochAfter = await readCacheEpoch(db);
  if (epochAfter > epochBefore) {
    invalidateIsolateCache(db);
    return { invalidated: true, cacheEpoch: epochAfter };
  }

  return { invalidated: false };
}

export async function handleQueue(
  batch: MessageBatch<unknown>,
  env: RinEnv,
  _ctx: ExecutionContext,
  communityPlugins: readonly RegisteredServerPluginEntry[] = [],
  staticLockedIds: readonly string[] = [],
  existingHost?: ServerPluginHost,
  aotDispatch?: AotPluginDispatch,
): Promise<HandleScheduledResult> {
  const resolvedEnv = normalizePrimaryD1Env(env);
  const db = resolvedEnv.DB;
  if (!db) {
    return { invalidated: false };
  }
  const prevEpoch = await readCacheEpoch(db);
  const host =
    existingHost ?? createBackgroundHost(db, communityPlugins, staticLockedIds, aotDispatch);
  await host.reconcileForQueue(resolvedEnv, db);

  for (const message of batch.messages) {
    try {
      const task = message.body as BackgroundTaskPayload | null;
      const attempts = typeof message.attempts === "number" ? message.attempts : 1;
      const isFinalAttempt = attempts >= 3;

      if (task?.type === "webhook") {
        const event = String(task.data?.event ?? "rin.event");
        const payload = (task.data?.payload as Record<string, unknown>) ?? {};
        const handled = await host.dispatchQueueTask(
          "notifications:dispatch",
          { event, payload },
          {
            db: db as unknown as RinD1Database,
            env: resolvedEnv as unknown as Record<string, unknown>,
            attempts,
            isFinalAttempt,
          },
        );
        if (!handled) {
          const webhookCfg = await readSetting<StoredWebhookConfig>(
            db,
            SETTING_KEYS.WEBHOOK_CONFIG,
            {
              url: "",
              secret: "",
            },
          );
          if (webhookCfg.url) {
            await dispatchWebhook(webhookCfg, event, payload);
          }
        }
      } else if (task?.type) {
        const handled = await host.dispatchQueueTask(task.type, task.data ?? {}, {
          db: db as unknown as RinD1Database,
          env: resolvedEnv as unknown as Record<string, unknown>,
          attempts,
          isFinalAttempt,
        });
        if (!handled) {
          console.warn(
            `[queue] Dropping task "${task.type}" because no active plugin handles it (disabled or uninstalled).`,
          );
        }
      }
      message.ack();
    } catch (err) {
      console.error("[queue] Task processing failed, scheduling retry:", err);
      message.retry();
    }
  }

  const nextEpoch = await readCacheEpoch(db);
  if (nextEpoch > prevEpoch) {
    invalidateIsolateCache();
    return { invalidated: true, cacheEpoch: nextEpoch };
  }
  return { invalidated: false };
}

export async function handleEmail(
  message: InboundEmailMessage,
  env: RinEnv,
  ctx: ExecutionContext,
  communityPlugins: readonly RegisteredServerPluginEntry[] = [],
  staticLockedIds: readonly string[] = [],
  existingHost?: ServerPluginHost,
  aotDispatch?: AotPluginDispatch,
): Promise<{ handled: boolean }> {
  const resolvedEnv = normalizePrimaryD1Env(env);
  const db = resolvedEnv.DB;
  if (!db) {
    message.setReject("Database not configured");
    return { handled: false };
  }
  const host =
    existingHost ?? createBackgroundHost(db, communityPlugins, staticLockedIds, aotDispatch);
  await host.reconcileForEmail(resolvedEnv, db);
  const count = await host.runEmailAll({
    db: db as unknown as RinD1Database,
    env: resolvedEnv as unknown as Record<string, unknown>,
    message,
    execCtx: ctx,
  });
  if (count === 0) {
    message.setReject("Recipient address not configured");
    return { handled: false };
  }
  return { handled: true };
}
