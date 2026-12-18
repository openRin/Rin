import { registerBlogPublicI18n } from "@openrin/blog-core/i18n/public";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import { registerFeedRoutes } from "@openrin/plugin-entries/feeds";
import { registerSitemapRoute } from "@openrin/plugin-entries/sitemap";
import {
  handleMirrorAfterApiMutation,
  handleMirrorQueueBatch,
  registerMirrorKernelService,
} from "@openrin/plugin-r2-mirror/mirror-hooks";
import type { WorkerLifecycleHooks } from "@openrin/web-host";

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
