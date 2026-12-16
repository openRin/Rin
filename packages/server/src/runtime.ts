import type { RinD1Database, SupportedLocale } from "@openrin/contracts";
import { dispatchWebhook, readSetting, SETTING_KEYS } from "@openrin/core";
import { translateEntryToLocale } from "./ai-translate-entry.ts";
import { resolveTaskQueue } from "./cf-bindings.ts";
import type { RinEnv, ServerEnv } from "./env.ts";
import { compressAssetWithImagesBinding } from "./media-compress.ts";
import { invalidateCorsOriginsCache } from "./middleware/cors.ts";
import { invalidateFeatureStatesCache } from "./middleware/feature.ts";
import { type RegisteredServerPluginEntry, ServerPluginHost } from "./plugin-host.ts";
import { createBuiltinServerPlugins } from "./plugins/builtin.ts";
import { Router } from "./router.ts";
import type { StoredWebhookConfig } from "./routes/admin-settings.ts";
import { invalidateMetaSettingCaches } from "./routes/meta.ts";
import { invalidateOAuthConfigCache } from "./routes/oauth.ts";
import { invalidateSetupInitializedCache } from "./routes/setup.ts";

export interface BackgroundTaskPayload {
  type: string;
  data: Record<string, unknown>;
}

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

export async function enqueueOrRunTask(
  env: RinEnv,
  ctx: WaitUntilContext | undefined,
  task: BackgroundTaskPayload,
  fallbackRunner: (payload: BackgroundTaskPayload) => Promise<void>,
): Promise<void> {
  const queue = resolveTaskQueue(env);
  if (queue) {
    try {
      await queue.binding.send(task);
      return;
    } catch (err) {
      console.warn(
        `Queue binding "${queue.bindingName}" send failed, falling back to async runner:`,
        err,
      );
    }
  }

  if (ctx) {
    ctx.waitUntil(fallbackRunner(task));
    return;
  }

  await fallbackRunner(task);
}

export async function enqueueOrRunTaskBatch(
  env: RinEnv,
  ctx: WaitUntilContext | undefined,
  tasks: readonly BackgroundTaskPayload[],
  fallbackRunner: (tasks: readonly BackgroundTaskPayload[]) => Promise<void>,
): Promise<"queue" | "async"> {
  if (tasks.length === 0) {
    return resolveTaskQueue(env) ? "queue" : "async";
  }

  const queue = resolveTaskQueue(env);
  if (queue) {
    try {
      const binding = queue.binding as Queue<unknown> & {
        sendBatch?: (messages: Array<{ body: unknown }>) => Promise<void>;
      };
      if (typeof binding.sendBatch === "function") {
        for (let i = 0; i < tasks.length; i += 100) {
          const chunk = tasks.slice(i, i + 100).map((body) => ({ body }));
          await binding.sendBatch(chunk);
        }
      } else {
        for (const task of tasks) {
          await queue.binding.send(task);
        }
      }
      return "queue";
    } catch (err) {
      console.warn(
        `Queue binding "${queue.bindingName}" batch send failed, falling back to async runner:`,
        err,
      );
    }
  }

  if (ctx) {
    ctx.waitUntil(fallbackRunner(tasks));
    return "async";
  }

  await fallbackRunner(tasks);
  return "async";
}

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
  communityPlugins: readonly RegisteredServerPluginEntry[] = [],
  staticLockedIds: readonly string[] = [],
): ServerPluginHost {
  const dummyApp = new Router<ServerEnv>();
  return new ServerPluginHost(
    dummyApp,
    db,
    [
      ...createBuiltinServerPlugins(() => new Response("Not Found", { status: 404 })),
      ...communityPlugins,
    ],
    staticLockedIds,
  );
}

export async function handleScheduled(
  controller: ScheduledController,
  env: RinEnv,
  ctx: ExecutionContext,
  communityPlugins: readonly RegisteredServerPluginEntry[] = [],
  staticLockedIds: readonly string[] = [],
  existingHost?: ServerPluginHost,
): Promise<HandleScheduledResult> {
  const db = env.DB;
  const nowIso = new Date().toISOString();
  let epochBefore = 0;
  try {
    const [, epochRes] = await db.batch([
      db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(nowIso),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.CACHE_EPOCH),
    ]);
    const rawEpoch = (epochRes?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    if (rawEpoch) {
      const parsedEpoch = Number(JSON.parse(rawEpoch));
      if (Number.isFinite(parsedEpoch) && parsedEpoch > 0) {
        epochBefore = parsedEpoch;
      }
    }
  } catch {
    // Best-effort cleanup and epoch read
  }

  const host = existingHost ?? createBackgroundHost(db, communityPlugins, staticLockedIds);
  await host.reconcile(env, db);
  await host.runCronAll({
    db: db as unknown as RinD1Database,
    env: env as unknown as Record<string, unknown>,
    controller,
    execCtx: ctx,
  });

  const epochAfter = await readCacheEpoch(db);
  if (epochAfter > epochBefore) {
    invalidateFeatureStatesCache(db);
    invalidateCorsOriginsCache();
    invalidateMetaSettingCaches(db);
    invalidateOAuthConfigCache(db);
    invalidateSetupInitializedCache(db);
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
): Promise<void> {
  const db = env.DB;
  const host = existingHost ?? createBackgroundHost(db, communityPlugins, staticLockedIds);
  await host.reconcile(env, db);

  for (const message of batch.messages) {
    try {
      const task = message.body as BackgroundTaskPayload | null;
      const attempts = typeof message.attempts === "number" ? message.attempts : 1;
      const isFinalAttempt = attempts >= 3;

      if (task?.type === "media-compress") {
        const assetId = Number(task.data?.assetId);
        const overwrite = task.data?.overwrite === true;
        const jobId = typeof task.data?.jobId === "string" ? task.data.jobId : undefined;
        if (Number.isFinite(assetId) && assetId > 0) {
          const res = await compressAssetWithImagesBinding(env, db, assetId, {
            overwrite,
            jobId,
            skipFailureRecord: !isFinalAttempt,
          });
          if (!res.ok && !res.skipped && !isFinalAttempt) {
            throw new Error("Media compression failed");
          }
        }
      } else if (task?.type === "ai-translate-entry") {
        const entryId = Number(task.data?.entryId);
        const targetLocale =
          typeof task.data?.targetLocale === "string"
            ? (task.data.targetLocale as SupportedLocale)
            : undefined;
        const sourceLocale =
          typeof task.data?.sourceLocale === "string"
            ? (task.data.sourceLocale as SupportedLocale)
            : undefined;
        const overwrite = task.data?.overwrite === true;
        const jobId = typeof task.data?.jobId === "string" ? task.data.jobId : undefined;

        if (Number.isFinite(entryId) && entryId > 0 && targetLocale) {
          const res = await translateEntryToLocale(db, entryId, targetLocale, {
            sourceLocale,
            overwrite,
            env,
            jobId,
            skipFailureRecord: !isFinalAttempt,
          });
          if (!res.ok && !res.skipped && !isFinalAttempt) {
            throw new Error(res.reason || "AI entry translation failed");
          }
        }
      } else if (task?.type === "webhook") {
        const webhookCfg = await readSetting<StoredWebhookConfig>(db, SETTING_KEYS.WEBHOOK_CONFIG, {
          url: "",
          secret: "",
        });
        if (webhookCfg.url) {
          await dispatchWebhook(
            webhookCfg,
            String(task.data?.event ?? "rin.event"),
            (task.data?.payload as Record<string, unknown>) ?? {},
          );
        }
      } else if (task?.type) {
        const handled = await host.dispatchQueueTask(task.type, task.data ?? {}, {
          db: db as unknown as RinD1Database,
          env: env as unknown as Record<string, unknown>,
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
    } catch {
      message.retry();
    }
  }
}
