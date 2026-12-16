import type { RinPluginScheduledContext, SupportedLocale } from "@openrin/contracts";
import {
  dispatchWebhook,
  parseLockedModuleIds,
  readSetting,
  resolveModuleStates,
  SETTING_KEYS,
} from "@openrin/core";
import { generateAiSummaryForEntry } from "./ai-summary.ts";
import { translateEntryToLocale } from "./ai-translate-entry.ts";
import { resolveKvNamespace, resolveTaskQueue } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import { checkAllFriendsHealth } from "./friends-health.ts";
import type { ServerCommunityModule } from "./index.ts";
import { compressAssetWithImagesBinding } from "./media-compress.ts";
import { invalidateCorsOriginsCache } from "./middleware/cors.ts";
import { invalidateFeatureStatesCache } from "./middleware/feature.ts";
import { compactAnalyticsBuckets } from "./plugins/analytics-insights/compactor.ts";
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

/**
 * Dispatches work to Cloudflare Queue when bound, gracefully falling back
 * to ctx.waitUntil() so Free Tier deployments work with zero Queue bindings.
 */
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

const KV_EPOCH_KEY = "rin:meta:epoch";

async function syncKvEpoch(env: RinEnv, db: D1Database): Promise<void> {
  const kv = resolveKvNamespace(env)?.binding;
  if (!kv) return;
  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.CACHE_EPOCH)
      .first<{ value_json?: string }>();
    const parsed = row?.value_json ? Number(JSON.parse(row.value_json)) : 0;
    const cacheEpoch = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    await kv.put(KV_EPOCH_KEY, JSON.stringify({ cacheEpoch, invalidatedAt: Date.now() }), {
      expirationTtl: 86400,
    });
  } catch {
    // Best-effort KV epoch sync
  }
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

export async function handleScheduled(
  controller: ScheduledController,
  env: RinEnv,
  ctx: ExecutionContext,
  communityModules: readonly ServerCommunityModule[] = [],
  staticLockedIds: readonly string[] = [],
): Promise<HandleScheduledResult> {
  const db = env.DB;
  const nowIso = new Date().toISOString();
  const extraManifests = communityModules.map((mod) => mod.manifest);
  const lockedIds = parseLockedModuleIds(env.RIN_FORCE_PLUGINS, extraManifests, staticLockedIds);

  let modules = resolveModuleStates(undefined, extraManifests, lockedIds);
  let epochBefore = 0;
  try {
    const [, modRes, epochRes] = await db.batch([
      db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(nowIso),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.MODULES_STATES),
      db
        .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
        .bind(SETTING_KEYS.CACHE_EPOCH),
    ]);
    const rawMod = (modRes?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    if (rawMod) {
      const parsed = JSON.parse(rawMod) as Partial<Record<string, boolean>>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        modules = resolveModuleStates(parsed, extraManifests, lockedIds);
      }
    }
    const rawEpoch = (epochRes?.results?.[0] as { value_json?: string } | undefined)?.value_json;
    if (rawEpoch) {
      const parsedEpoch = Number(JSON.parse(rawEpoch));
      if (Number.isFinite(parsedEpoch) && parsedEpoch > 0) {
        epochBefore = parsedEpoch;
      }
    }
  } catch {
    // Best-effort cleanup and settings read
  }

  if (modules.friends) {
    await checkAllFriendsHealth(db).catch(() => {});
    await syncKvEpoch(env, db);
  }
  if (modules["analytics-insights"] !== false) {
    await compactAnalyticsBuckets(db).catch(() => {});
  }

  let ranPluginScheduled = false;
  for (const mod of communityModules) {
    if (!mod.onScheduled || !modules[mod.manifest.id]) {
      continue;
    }
    ranPluginScheduled = true;
    await mod.onScheduled({
      db: db as unknown as RinPluginScheduledContext["db"],
      env: env as unknown as Record<string, unknown>,
      controller,
      ctx,
    });
  }

  if (ranPluginScheduled) {
    const epochAfter = await readCacheEpoch(db);
    if (epochAfter > epochBefore) {
      invalidateFeatureStatesCache(db);
      invalidateCorsOriginsCache();
      invalidateMetaSettingCaches(db);
      invalidateOAuthConfigCache(db);
      invalidateSetupInitializedCache(db);
      await syncKvEpoch(env, db);
      return { invalidated: true, cacheEpoch: epochAfter };
    }
  }

  return { invalidated: false };
}

export async function handleQueue(
  batch: MessageBatch<unknown>,
  env: RinEnv,
  _ctx: ExecutionContext,
): Promise<void> {
  const db = env.DB;

  for (const message of batch.messages) {
    try {
      const task = message.body as BackgroundTaskPayload | null;
      if (task?.type === "ai-summary") {
        const entryId = Number(task.data?.entryId);
        const locale = typeof task.data?.locale === "string" ? task.data.locale : undefined;
        if (Number.isFinite(entryId) && entryId > 0) {
          await generateAiSummaryForEntry(db, entryId, locale, undefined, "en", env);
          await syncKvEpoch(env, db);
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
        const attempts = typeof message.attempts === "number" ? message.attempts : 1;
        const isFinalAttempt = attempts >= 3;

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
          if (res.ok) {
            await syncKvEpoch(env, db);
          }
        }
      } else if (task?.type === "media-compress") {
        const assetId = Number(task.data?.assetId);
        const overwrite = task.data?.overwrite === true;
        const jobId = typeof task.data?.jobId === "string" ? task.data.jobId : undefined;
        const attempts = typeof message.attempts === "number" ? message.attempts : 1;
        const isFinalAttempt = attempts >= 3;
        if (Number.isFinite(assetId) && assetId > 0) {
          const res = await compressAssetWithImagesBinding(env, db, assetId, {
            overwrite,
            jobId,
            skipFailureRecord: !isFinalAttempt,
          });
          if (!res.ok && !res.skipped && !isFinalAttempt) {
            throw new Error("Media compression failed");
          }
          if (res.ok) {
            await syncKvEpoch(env, db);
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
      }
      message.ack();
    } catch {
      message.retry();
    }
  }
}
