import {
  type RinEnv,
  resolveMirrorBucket,
  handleScheduled as serverHandleScheduled,
} from "@openrin/server";
import { COMMUNITY_MODULES, FORCED_MODULE_IDS } from "../../rin.config.ts";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";
import { syncMirrorFull } from "../lib/r2-mirror.ts";

export { handleQueue } from "@openrin/server";

export async function handleScheduled(
  controller: ScheduledController,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const result = await serverHandleScheduled(
    controller,
    env,
    ctx,
    COMMUNITY_MODULES,
    FORCED_MODULE_IDS,
  );
  if (result.invalidated) {
    invalidateIsolateCaches();
    if (env.SITE_ORIGIN) {
      await invalidateEdgeEpoch(env.SITE_ORIGIN, result.cacheEpoch, undefined, env);
      if (resolveMirrorBucket(env)) {
        await syncMirrorFull(env, env.SITE_ORIGIN).catch(() => {});
      }
    }
  }
}
