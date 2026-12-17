import { resolveTaskQueue } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";
import { AppError } from "./errors.ts";

export interface BackgroundTaskPayload {
  type: string;
  data: Record<string, unknown>;
}

export function requireTaskQueue(env: RinEnv) {
  const queue = resolveTaskQueue(env);
  if (!queue) {
    throw new AppError("INTERNAL_ERROR", 503, "queue.notConfigured");
  }
  return queue;
}

export async function enqueueTask(env: RinEnv, task: BackgroundTaskPayload): Promise<void> {
  const queue = requireTaskQueue(env);
  await queue.binding.send(task);
}

export async function enqueueTaskBatch(
  env: RinEnv,
  tasks: readonly BackgroundTaskPayload[],
): Promise<void> {
  if (tasks.length === 0) return;
  const queue = requireTaskQueue(env);
  const binding = queue.binding as Queue<unknown> & {
    sendBatch?: (messages: Array<{ body: unknown }>) => Promise<void>;
  };
  if (typeof binding.sendBatch === "function") {
    for (let i = 0; i < tasks.length; i += 100) {
      const chunk = tasks.slice(i, i + 100).map((body) => ({ body }));
      await binding.sendBatch(chunk);
    }
    return;
  }
  for (const task of tasks) {
    await queue.binding.send(task);
  }
}
