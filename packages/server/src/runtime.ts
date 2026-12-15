import type { RinEnv } from "./env.ts";

export interface BackgroundTaskPayload {
  type: string;
  data: Record<string, unknown>;
}

/**
 * Dispatches work to Cloudflare Queue when bound, gracefully falling back
 * to ctx.waitUntil() so Free Tier deployments work with zero Queue bindings.
 */
export async function enqueueOrRunTask(
  env: RinEnv,
  ctx: ExecutionContext | undefined,
  task: BackgroundTaskPayload,
  fallbackRunner: (payload: BackgroundTaskPayload) => Promise<void>,
): Promise<void> {
  if (env.TASK_QUEUE) {
    await env.TASK_QUEUE.send(task);
    return;
  }

  if (ctx) {
    ctx.waitUntil(fallbackRunner(task));
    return;
  }

  await fallbackRunner(task);
}

export async function handleScheduled(
  _controller: ScheduledController,
  _env: RinEnv,
  _ctx: ExecutionContext,
): Promise<void> {
  // Cron handlers (friend link health check, stale session cleanup) land in Phase 2/5.
}

export async function handleQueue(
  batch: MessageBatch<unknown>,
  _env: RinEnv,
  _ctx: ExecutionContext,
): Promise<void> {
  for (const message of batch.messages) {
    message.ack();
  }
}
