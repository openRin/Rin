import { resolveTaskQueue } from "./cf-bindings.ts";
import type { RinEnv } from "./env.ts";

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
