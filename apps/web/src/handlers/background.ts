import { type RinEnv, handleScheduled as serverHandleScheduled } from "@openrin/server";
import { COMMUNITY_MODULES } from "../../rin.config.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";

export { handleQueue } from "@openrin/server";

export async function handleScheduled(
  controller: ScheduledController,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  await serverHandleScheduled(controller, env, ctx, COMMUNITY_MODULES);
  if (COMMUNITY_MODULES.some((mod) => typeof mod.onScheduled === "function")) {
    invalidateIsolateCaches();
  }
}
