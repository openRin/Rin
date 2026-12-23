import "@openrin/blog-core/events";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import type { ResourceRuntimeService } from "@openrin/edge-core/resources";
import {
  type AdminSettingsSection,
  defineServerPlugin,
  type TurnstileService,
} from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { registerFriendsServerErrors } from "./i18n/server-errors.ts";
import { FRIENDS_MIGRATIONS } from "./migrations.ts";
import { FRIENDS_SETTING_PROVENANCE_RULES, FRIENDS_TABLE_PROVENANCE } from "./provenance.ts";
import { FRIENDS_MCP_TOOLS } from "./server/mcp-tools.ts";
import {
  registerFriendsMediaHooks,
  registerFriendsMediaRewriteHooks,
} from "./server/media-hooks.ts";
import { FRIEND_NOTIFICATION_EVENTS } from "./server/notification-events.ts";
import { friendsLinksResourceSpec } from "./server/resource-schema.ts";
import { friendsSettingsSection } from "./server/settings.ts";

registerBlogPermissions();
registerFriendsServerErrors();

export { FRIENDS_MIGRATIONS };

function extractSelfHost(rawOrigin: unknown): string | undefined {
  if (typeof rawOrigin !== "string") return undefined;
  const trimmed = rawOrigin.trim();
  if (!trimmed) return undefined;
  try {
    return new URL(trimmed).hostname || undefined;
  } catch {
    return undefined;
  }
}

function parseAvatarQueuePayload(data: Record<string, unknown>) {
  const rawIds = Array.isArray(data.ids) ? data.ids : [];
  const ids = rawIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) return null;
  return {
    ids,
    selfOrigin: typeof data.selfOrigin === "string" ? data.selfOrigin : "",
    uploaderId:
      typeof data.uploaderId === "number" && Number.isInteger(data.uploaderId)
        ? data.uploaderId
        : null,
  };
}

export const friendsServerPlugin = defineServerPlugin({
  id: "friends",
  name: "Friends",
  description: "Blogroll links, public application flow, and optional Cron health checks",
  defaultEnabled: true,
  ownedTables: ["friends"],
  migrations: FRIENDS_MIGRATIONS,
  inject: {
    required: ["router", "cron"],
    optional: ["notifier", "mcp", "turnstile", "queue", "cache"],
  },
  apply(ctx) {
    const router = ctx.require("router");
    const cron = ctx.require("cron");

    ctx.onDispose(
      router.lazy("/v1/friends", () =>
        import("./server/routes.ts").then((m) =>
          m.createPublicFriendsRoutes(
            () => ctx.service("turnstile") as TurnstileService | undefined,
            ctx.emit,
          ),
        ),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/friends", () =>
        import("./server/routes.ts").then((m) => m.createAdminFriendsRoutes(ctx.emit)),
      ),
    );

    ctx.onDispose(
      cron.register("friends:health", async ({ db, env }) => {
        const { checkAllFriendsHealth } = await import("./server/friends-health.ts");
        const selfHost = extractSelfHost(env?.SITE_ORIGIN);
        await checkAllFriendsHealth(db as unknown as D1Database, { selfHost }).catch((err) => {
          console.warn("[friends] Health check failed:", err);
        });
      }),
    );

    ctx.on("sitemap:urls", (urls) => [
      ...urls,
      { path: "/friends", changefreq: "weekly", priority: 0.5 },
    ]);

    registerMcpToolList(ctx, FRIENDS_MCP_TOOLS);

    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        cacheCtx.onDispose(cache.registerTableProvenance(FRIENDS_TABLE_PROVENANCE));
      }
      if (cache.registerSettingProvenance) {
        for (const rule of FRIENDS_SETTING_PROVENANCE_RULES) {
          cacheCtx.onDispose(cache.registerSettingProvenance(rule));
        }
      }
    });

    ctx.inject(["notifier"], (nCtx) => {
      const notifier = nCtx.require("notifier");
      if (notifier.registerEvent) {
        for (const eventDef of FRIEND_NOTIFICATION_EVENTS) {
          nCtx.onDispose(notifier.registerEvent(eventDef));
        }
      }
    });

    ctx.on("admin:settings-sections", (sections) => [
      ...(sections as AdminSettingsSection[]),
      friendsSettingsSection,
    ]);

    ctx.on("settings:before-save", (payload) => {
      const friendsSec = payload.sections.friends;
      if (!friendsSec || !Object.hasOwn(friendsSec, "noticeMd")) return;
      if (typeof friendsSec.noticeMd !== "string") return;
      // Strip disallowed ASCII control chars (keep tab, LF, CR) before save/render.
      // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control char sanitization
      const sanitized = friendsSec.noticeMd.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "").trim();
      return {
        ...payload,
        sections: {
          ...payload.sections,
          friends: {
            ...friendsSec,
            noticeMd: sanitized,
          },
        },
      };
    });

    ctx.on("media:collect-live-refs", registerFriendsMediaHooks);
    ctx.on("media:rewrite-urls", registerFriendsMediaRewriteHooks);

    ctx.on("analytics:overview-batch", ({ db, statements, applyResults }) => {
      statements.push(db.prepare("SELECT COUNT(*) AS cnt FROM friends WHERE status = 'pending'"));
      applyResults.push((results, offset) => {
        const row = results[offset]?.results?.[0] as { cnt?: number } | undefined;
        return { pendingFriends: Number(row?.cnt ?? 0) };
      });
    });

    ctx.inject(["resources"], (resCtx) => {
      const resources = resCtx.require("resources") as ResourceRuntimeService;
      resCtx.onDispose(resources.register("friends", friendsLinksResourceSpec));
    });

    ctx.inject(["queue"], (qCtx) => {
      const queue = qCtx.require("queue");
      qCtx.onDispose(
        queue.register(
          "friends:localize-avatars",
          async (data, taskCtx) => {
            const payload = parseAvatarQueuePayload(data);
            if (!payload) return;
            const { localizeFriendAvatarsByIds } = await import("./server/friends-avatars.ts");
            await localizeFriendAvatarsByIds(
              {
                db: taskCtx.db as unknown as D1Database,
                env: taskCtx.env as unknown as RinEnv,
                selfOrigin: payload.selfOrigin,
                uploaderId: payload.uploaderId,
              },
              payload.ids,
              { emit: ctx.emit },
            );
          },
          {
            pluginId: "friends",
            title: "adminFriends.taskLocalizeAvatars",
            permission: "friends:manage",
            cacheScope: "friends",
            retryable: true,
          },
        ),
      );
      qCtx.onDispose(
        queue.register(
          "friends:recompress-avatars",
          async (data, taskCtx) => {
            const payload = parseAvatarQueuePayload(data);
            if (!payload) return;
            const { recompressFriendAvatarsByIds } = await import("./server/friends-recompress.ts");
            await recompressFriendAvatarsByIds(
              {
                db: taskCtx.db as unknown as D1Database,
                env: taskCtx.env as unknown as RinEnv,
                selfOrigin: payload.selfOrigin,
                uploaderId: payload.uploaderId,
              },
              { ids: payload.ids, force: data.force === true, allowQueue: false, emit: ctx.emit },
            );
          },
          {
            pluginId: "friends",
            title: "adminFriends.taskRecompressAvatars",
            permission: "friends:manage",
            cacheScope: "friends",
            retryable: true,
          },
        ),
      );
    });
  },
});

export default friendsServerPlugin;
