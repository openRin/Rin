import {
  fetchSiteContextFast,
  registerBlogI18n,
  registerBlogPermissions,
} from "@openrin/blog-core";
import {
  handleMirrorAfterApiMutation,
  handleMirrorQueueBatch,
  registerMirrorKernelService,
} from "@openrin/plugin-r2-mirror/mirror-hooks";
import type { WorkerLifecycleHooks } from "@openrin/web-host";
import { registerFeedRoutes } from "./plugins/entries/src/server/feeds.ts";
import { registerSitemapRoute } from "./plugins/entries/src/server/sitemap.ts";

registerBlogI18n();
registerBlogPermissions();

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
