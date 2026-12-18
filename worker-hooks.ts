import { registerBlogPermissions } from "@openrin/blog-core";
import { registerBlogPublicI18n } from "@openrin/blog-core/i18n/public";
import {
  handleMirrorAfterApiMutation,
  handleMirrorQueueBatch,
  registerMirrorKernelService,
} from "@openrin/plugin-r2-mirror/mirror-hooks";
import type { WorkerLifecycleHooks } from "@openrin/web-host";
import { registerFeedRoutes } from "./plugins/entries/src/server/feeds.ts";
import { registerSitemapRoute } from "./plugins/entries/src/server/sitemap.ts";

registerBlogPublicI18n();
registerBlogPermissions();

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
