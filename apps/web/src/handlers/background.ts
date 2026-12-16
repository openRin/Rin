import { type RinEnv, handleScheduled as serverHandleScheduled } from "@openrin/server";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";

export { handleQueue } from "@openrin/server";

export async function handleScheduled(
  controller: ScheduledController,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  await serverHandleScheduled(controller, env, ctx);
  if (env.RIN_DEMO_MODE === "true") {
    invalidateIsolateCaches();
  }
}
