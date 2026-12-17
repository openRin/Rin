import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket } from "@openrin/server/bindings";
import { handleScheduled as serverHandleScheduled } from "@openrin/server/runtime";
import {
  BUNDLED_SERVER_PLUGINS,
  COMMUNITY_SERVER_PLUGINS,
  FORCED_MODULE_IDS,
} from "../generated/server-plugins.ts";
import { invalidateEdgeEpoch } from "../lib/edge-cache.ts";
import { invalidateIsolateCaches } from "../lib/isolate-cache.ts";
import { syncMirrorFull } from "../lib/r2-mirror.ts";

export { handleQueue } from "@openrin/server/runtime";

export async function handleScheduled(
  controller: ScheduledController,
  env: RinEnv,
  ctx: ExecutionContext,
): Promise<void> {
  const result = await serverHandleScheduled(
    controller,
    env,
    ctx,
    [...BUNDLED_SERVER_PLUGINS, ...COMMUNITY_SERVER_PLUGINS],
    FORCED_MODULE_IDS,
  );
  if (result.invalidated) {
    invalidateIsolateCaches();
    if (env.SITE_ORIGIN) {
      await invalidateEdgeEpoch(env.SITE_ORIGIN, result.cacheEpoch);
      if (resolveMirrorBucket(env)) {
        await syncMirrorFull(env, env.SITE_ORIGIN).catch(() => {});
      }
    }
  }
}
