import { dispatchWebhook, fetchSiteContextFast, readSetting, SETTING_KEYS } from "@openrin/core";
import { generateAiSummaryForEntry } from "./ai-summary.ts";
import { resolveTaskQueue } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import { checkAllFriendsHealth } from "./friends-health.ts";
import { compactAnalyticsBuckets } from "./plugins/analytics-insights/compactor.ts";
import type { StoredWebhookConfig } from "./routes/admin-settings.ts";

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

export async function handleScheduled(
  _controller: ScheduledController,
  env: RinEnv,
  _ctx: ExecutionContext,
): Promise<void> {
  const db = env.DB;
  const nowIso = new Date().toISOString();

  await db
    .prepare("DELETE FROM sessions WHERE expires_at < ?")
    .bind(nowIso)
    .run()
    .catch(() => {});

  const site = await fetchSiteContextFast(db);
  if (site.modules.friends) {
    await checkAllFriendsHealth(db).catch(() => {});
  }
  if (site.modules["analytics-insights"] !== false) {
    await compactAnalyticsBuckets(db).catch(() => {});
  }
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
