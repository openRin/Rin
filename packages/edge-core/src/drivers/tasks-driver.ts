import type { Disposer } from "@openrin/plugin-kernel";
import type {
  EdgeExecutionContext,
  EdgeMessageBatch,
  EdgeQueue,
  EdgeScheduledController,
} from "./types.ts";

export interface TaskEnvelope<TPayload = unknown> {
  readonly task: string;
  readonly payload: TPayload;
  readonly enqueuedAt: number;
}

export type TaskHandler<TPayload = unknown> = (payload: TPayload) => void | Promise<void>;
export type CronHandler = (controller: EdgeScheduledController) => void | Promise<void>;

export class EdgeTasksDriver {
  private readonly handlers = new Map<string, TaskHandler<unknown>>();
  private readonly crons: Array<{ schedule: string; handler: CronHandler }> = [];

  register<TPayload = unknown>(taskName: string, handler: TaskHandler<TPayload>): Disposer {
    this.handlers.set(taskName, handler as TaskHandler<unknown>);
    return () => {
      if (this.handlers.get(taskName) === (handler as TaskHandler<unknown>)) {
        this.handlers.delete(taskName);
      }
    };
  }

  cron(schedule: string, handler: CronHandler): Disposer {
    const entry = { schedule, handler };
    this.crons.push(entry);
    return () => {
      const idx = this.crons.indexOf(entry);
      if (idx >= 0) this.crons.splice(idx, 1);
    };
  }

  async enqueue<TPayload = unknown>(
    taskName: string,
    payload: TPayload,
    options?: {
      queue?: EdgeQueue | null;
      execCtx?: EdgeExecutionContext;
      delaySeconds?: number;
    },
  ): Promise<"queue" | "waitUntil" | "inline"> {
    if (options?.queue) {
      const envelope: TaskEnvelope<TPayload> = {
        task: taskName,
        payload,
        enqueuedAt: Date.now(),
      };
      await options.queue.send(envelope, {
        ...(options.delaySeconds !== undefined ? { delaySeconds: options.delaySeconds } : {}),
      });
      return "queue";
    }

    const handler = this.handlers.get(taskName);
    if (!handler) {
      return "inline";
    }

    const run = Promise.resolve().then(() => handler(payload));
    if (options?.execCtx) {
      options.execCtx.waitUntil(run);
      return "waitUntil";
    }
    await run;
    return "inline";
  }

  async handleQueueBatch(batch: EdgeMessageBatch<TaskEnvelope>): Promise<void> {
    for (const msg of batch.messages) {
      const body = msg.body;
      if (!body || typeof body.task !== "string") {
        msg.ack();
        continue;
      }
      const handler = this.handlers.get(body.task);
      if (!handler) {
        // Disabled or uninstalled plugin task: ack cleanly to avoid retry storms.
        msg.ack();
        continue;
      }
      try {
        await handler(body.payload);
        msg.ack();
      } catch (err) {
        console.error(`[edge-tasks] task "${body.task}" failed:`, err);
        msg.retry();
      }
    }
  }

  async handleScheduled(controller: EdgeScheduledController): Promise<void> {
    for (const item of [...this.crons]) {
      if (item.schedule === "*" || item.schedule === controller.cron) {
        try {
          await item.handler(controller);
        } catch (err) {
          console.error(`[edge-tasks] cron "${item.schedule}" failed:`, err);
        }
      }
    }
  }
}
