import { fetchSiteContextFast } from "@openrin/blog-core";
import {
  handleMirrorAfterApiMutation,
  handleMirrorQueueBatch,
  registerMirrorKernelService,
} from "@openrin/plugin-r2-mirror/mirror-hooks";
import type { WorkerLifecycleHooks } from "@openrin/web-host";
import { registerFeedRoutes } from "./plugins/entries/src/feeds.ts";
import { registerSitemapRoute } from "./plugins/entries/src/sitemap.ts";

export const siteContextFetcher = fetchSiteContextFast;

export const queryParamCacheRoutes: Readonly<Record<string, readonly string[]>> = {
  "/search": ["q"],
};

export const hooks: WorkerLifecycleHooks = {
  metaExtraRoutes: [registerFeedRoutes, registerSitemapRoute],
  onApiKernelInit: registerMirrorKernelService,
  onAfterApiMutation: handleMirrorAfterApiMutation,
  onQueueBatch: async (batch, env, _ctx, runDefault) => {
    await handleMirrorQueueBatch(batch, env, runDefault);
  },
};
