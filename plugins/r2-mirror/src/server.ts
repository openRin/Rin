import "@openrin/blog-core/events";
import {
  type BackgroundJobDTO,
  type CacheNoticeDTO,
  DEFAULT_R2_CACHE_CONFIG,
  normalizeR2CacheConfig,
  type R2CacheConfig,
} from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { type AdminSettingsSection, defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { invalidateMetaSettingCaches } from "@openrin/server/meta";
import { createJsonSettingsSection } from "@openrin/server/settings";
import type { MirrorSyncHandler } from "./server/types.ts";

// Note: r2-mirror's plugin manifest declares `affectsPublicSite: false` because it is an
// optional infra/mirror module (disabling it falls back to live SSR). Changing its cache header
// settings below directly alters public Cache-Control responses, so this section sets true.
export const r2CacheSettingsSection = createJsonSettingsSection<R2CacheConfig>({
  id: "r2Cache",
  key: SETTING_KEYS.R2_CACHE_CONFIG,
  cacheScope: "full",
  affectsPublicSite: true,
  defaults: DEFAULT_R2_CACHE_CONFIG,
  toAdmin(stored) {
    return { ...normalizeR2CacheConfig(stored) };
  },
  fromInput(input) {
    return normalizeR2CacheConfig(input);
  },
  afterWrite({ env }) {
    invalidateMetaSettingCaches((env as unknown as RinEnv).DB);
  },
});

export const r2MirrorServerPlugin = defineServerPlugin({
  id: "r2-mirror",
  name: "Static Page Cache",
  description:
    "Pre-render public pages to Cloudflare R2 for static-site speed and cache header settings",
  defaultEnabled: true,
  inject: { required: ["router"], optional: ["mirrorSync"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/mirror", () =>
        import("./server/routes.ts").then((m) =>
          m.createAdminMirrorRoutes(
            () => ctx.service("mirrorSync") as MirrorSyncHandler | undefined,
          ),
        ),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/mirror", () =>
        import("./server/routes.ts").then((m) => m.createPublicMirrorRoutes()),
      ),
    );
    ctx.on("admin:settings-sections", (sections) => [
      ...(sections as AdminSettingsSection[]),
      r2CacheSettingsSection,
    ]);
    ctx.on("admin:cache-notices", async (rawPayload) => {
      const payload = rawPayload as unknown as {
        db: D1Database;
        env: RinEnv;
        origin: string;
        activeJobs?: readonly BackgroundJobDTO[];
        notices: CacheNoticeDTO[];
      };
      const { collectMirrorCacheNotices } = await import("./server/cache-notices.ts");
      await collectMirrorCacheNotices({
        db: payload.db,
        env: payload.env,
        origin: payload.origin,
        activeJobs: payload.activeJobs,
        notices: payload.notices,
      });
    });
    ctx.on("tasks:run-now", async (rawPayload) => {
      const payload = rawPayload as unknown as {
        env: RinEnv;
        job: BackgroundJobDTO;
        origin: string;
      };
      const { handleMirrorRunNow } = await import("./server/cache-notices.ts");
      return handleMirrorRunNow({
        env: payload.env,
        job: payload.job,
        origin: payload.origin,
      });
    });
  },
});

export default r2MirrorServerPlugin;
