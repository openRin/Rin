import "@openrin/blog-core/events";
import {
  BLOG_SETTING_KEYS,
  DEFAULT_ENTRIES_CONFIG,
  normalizeAutoCoverFromContent,
  normalizePostPermalinkFormat,
  type StoredEntriesConfig,
} from "@openrin/blog-core/contracts";
import { registerBlogPublicI18n } from "@openrin/blog-core/i18n/public";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import type { SupportedLocale } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import type { RinDatabase } from "@openrin/db";
import { defineServerPlugin, type MarkdownService } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveWorkersAi } from "@openrin/server/bindings";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { createJsonSettingsSection } from "@openrin/server/settings";
import { DEFAULT_AI_CONFIG, type StoredAiConfig } from "@openrin/server/settings-store";
import { registerEntriesServerErrors } from "./i18n/server-errors.ts";
import { ENTRIES_SETTING_PROVENANCE_RULES, ENTRIES_TABLE_PROVENANCE_RULES } from "./provenance.ts";
import { ENTRIES_MCP_TOOLS } from "./server/mcp-tools.ts";
import {
  registerEntriesMediaHooks,
  registerEntriesMediaRewriteHooks,
} from "./server/media-hooks.ts";
import { refineModuleWrites } from "./server/module-provenance.ts";
import { ENTRY_NOTIFICATION_EVENTS } from "./server/notification-events.ts";
import {
  collectEntriesCacheNotices,
  handleRerenderStaleTask,
  RERENDER_STALE_TASK,
} from "./server/stale-renders-worker.ts";
import { COMPILE_TRANSLATION_TASK } from "./server/translation-compile-constants.ts";

registerBlogPublicI18n();
registerBlogPermissions();
registerEntriesServerErrors();

export const entriesSettingsSection = createJsonSettingsSection<StoredEntriesConfig>({
  id: "entries",
  key: BLOG_SETTING_KEYS.ENTRIES_CONFIG,
  isPublic: true,
  cacheScope: "full",
  affectsPublicSite: true,
  defaults: DEFAULT_ENTRIES_CONFIG,
  toAdmin(stored) {
    return {
      postPermalinkFormat: normalizePostPermalinkFormat(stored.postPermalinkFormat),
      autoCoverFromContent: normalizeAutoCoverFromContent(stored.autoCoverFromContent),
    };
  },
  fromInput(input) {
    return {
      postPermalinkFormat: normalizePostPermalinkFormat(input.postPermalinkFormat),
      autoCoverFromContent: normalizeAutoCoverFromContent(input.autoCoverFromContent),
    };
  },
});

const aiSettingsSection = createJsonSettingsSection<StoredAiConfig>({
  id: "ai",
  key: SETTING_KEYS.AI_CONFIG,
  affectsPublicSite: false,
  defaults: DEFAULT_AI_CONFIG,
  secretField: "apiKey",
  toAdmin(stored, env) {
    const workersAi = resolveWorkersAi(env);
    return {
      apiUrl: stored.apiUrl,
      model: stored.model,
      workersAiModel: stored.workersAiModel ?? "",
      prompt: stored.prompt,
      hasApiKey: Boolean(stored.apiKey),
      workersAiBound: Boolean(workersAi),
      workersAiBindingName: workersAi?.bindingName ?? null,
    };
  },
  fromInput(input) {
    return {
      apiUrl: String(input.apiUrl ?? "").trim(),
      model: String(input.model ?? "").trim(),
      workersAiModel: String(input.workersAiModel ?? "").trim(),
      prompt: String(input.prompt ?? ""),
      apiKey: String(input.apiKey ?? "").trim(),
    };
  },
});

export const entriesServerPlugin = defineServerPlugin({
  id: "entries",
  name: "Entries & Pages",
  description: "Multilingual posts, pages, and AI entry translation",
  defaultEnabled: true,
  ownedTables: ["entries", "entry_translations", "entry_embeds"],
  inject: { required: ["router"], optional: ["queue", "mcp", "markdown", "notifier", "cache"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(router.use("/v1/admin/modules", refineModuleWrites));
    let markdownService: MarkdownService | null = null;
    ctx.inject(["markdown"], (mdCtx) => {
      markdownService = mdCtx.require("markdown");
      mdCtx.onDispose(() => {
        markdownService = null;
      });
    });

    ctx.onDispose(
      router.lazy("/v1/entries", () =>
        import("./server/routes-public.ts").then((m) => m.createPublicEntriesRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/entries", () =>
        import("./server/entries.ts").then((m) =>
          m.createEntryRoutes(ctx.emit, () => markdownService?.getHooks()),
        ),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/ai", () =>
        import("./server/ai.ts").then((m) => m.createAdminAiRoutes()),
      ),
    );

    ctx.inject(["queue"], (qPluginCtx) => {
      const queue = qPluginCtx.require("queue");
      const entryCacheScope = (data: Record<string, unknown>): string | null => {
        const id = Number(data.entryId);
        return Number.isInteger(id) && id > 0 ? `entry:${id}` : null;
      };
      qPluginCtx.onDispose(
        queue.register(
          COMPILE_TRANSLATION_TASK,
          async (data, qCtx) => {
            const { compileEntryTranslationTask } = await import("./server/translation-compile.ts");
            const compiled = await compileEntryTranslationTask(
              qCtx.db as unknown as RinDatabase,
              data,
              markdownService?.getHooks(),
              async (rows) => {
                await ctx.emit.parallel("entry:plain-text-updated", {
                  db: qCtx.db as unknown as import("@openrin/contracts").RinD1Database,
                  rows,
                });
              },
            );
            await qCtx.job?.advance(compiled ? "completed" : "skipped");
          },
          {
            pluginId: "entries",
            title: "adminEntries.taskCompile",
            permission: "entries:manage:own",
            cacheScope: entryCacheScope,
            retryable: true,
          },
        ),
      );
      qPluginCtx.onDispose(
        queue.register(
          "ai-translate-entry",
          async (data, qCtx) => {
            if (qCtx.job && (await qCtx.job.isCancelled())) {
              return;
            }
            const entryId = Number(data.entryId);
            const targetLocale =
              typeof data.targetLocale === "string"
                ? (data.targetLocale as SupportedLocale)
                : undefined;
            const sourceLocale =
              typeof data.sourceLocale === "string"
                ? (data.sourceLocale as SupportedLocale)
                : undefined;
            const overwrite = data.overwrite === true;
            const jobId = typeof data.jobId === "string" ? data.jobId : undefined;

            if (Number.isFinite(entryId) && entryId > 0 && targetLocale) {
              const { translateEntryToLocale } = await import("./ai/translate-entry.ts");
              const res = await translateEntryToLocale(
                qCtx.db as unknown as D1Database,
                entryId,
                targetLocale,
                {
                  sourceLocale,
                  overwrite,
                  env: qCtx.env as unknown as RinEnv,
                  jobId,
                  skipFailureRecord: !qCtx.isFinalAttempt,
                  markdownHooks: markdownService?.getHooks(),
                },
              );
              if (!res.ok && !res.skipped && !qCtx.isFinalAttempt) {
                throw new Error(res.reason || "AI entry translation failed");
              }
              if (qCtx.job) {
                if (res.skipped) await qCtx.job.advance("skipped", { cacheScope: "none" });
                else if (res.ok)
                  await qCtx.job.advance("completed", {
                    cacheScope: res.published ? `entry:${entryId}` : "none",
                  });
                else await qCtx.job.advance("failed", { error: res.reason, cacheScope: "none" });
              }
            }
          },
          {
            pluginId: "entries",
            title: "adminEntries.taskAiTranslate",
            permission: "entries:manage:own",
            cacheScope: entryCacheScope,
            retryable: false,
          },
        ),
      );
      qPluginCtx.onDispose(
        queue.register(
          RERENDER_STALE_TASK,
          async (data, qCtx) => {
            await handleRerenderStaleTask(data, qCtx, markdownService?.getHooks(), async (rows) => {
              await ctx.emit.parallel("entry:plain-text-updated", {
                db: qCtx.db as unknown as import("@openrin/contracts").RinD1Database,
                rows,
              });
            });
          },
          {
            pluginId: "entries",
            title: "adminEntries.taskRerenderStale",
            permission: "entries:manage:any",
            retryable: false,
          },
        ),
      );
    });

    ctx.on("admin:cache-notices", async (payload) => {
      await collectEntriesCacheNotices(payload);
    });

    ctx.on("admin:settings-sections", (sections) => [
      ...sections,
      entriesSettingsSection,
      aiSettingsSection,
    ]);

    ctx.on("media:collect-live-refs", registerEntriesMediaHooks);
    ctx.on("media:rewrite-urls", registerEntriesMediaRewriteHooks);

    ctx.on("user:before-delete", async (rawPayload) => {
      const payload = rawPayload as { userId: number; db: D1Database };
      const row = await payload.db
        .prepare("SELECT 1 AS hit FROM entries WHERE author_id = ? LIMIT 1")
        .bind(payload.userId)
        .first<{ hit?: number }>();
      if (row?.hit) {
        return { blocked: true, messageKey: "users.cannotDeleteOwner" };
      }
      return undefined;
    });

    registerMcpToolList(ctx, ENTRIES_MCP_TOOLS);

    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      const registerTable = cache.registerTableProvenance?.bind(cache);
      const registerSetting = cache.registerSettingProvenance?.bind(cache);
      if (registerTable) {
        for (const rule of ENTRIES_TABLE_PROVENANCE_RULES) {
          cacheCtx.onDispose(registerTable(rule));
        }
      }
      if (registerSetting) {
        for (const rule of ENTRIES_SETTING_PROVENANCE_RULES) {
          cacheCtx.onDispose(registerSetting(rule));
        }
      }
    });

    ctx.inject(["notifier"], (nCtx) => {
      const notifier = nCtx.require("notifier");
      if (notifier.registerEvent) {
        for (const eventDef of ENTRY_NOTIFICATION_EVENTS) {
          nCtx.onDispose(notifier.registerEvent(eventDef));
        }
      }
      nCtx.on("entry:after-publish", async (payload) => {
        await notifier.enqueue?.("entry.published", {
          entryId: payload.entryId,
          slug: payload.slug,
          title: payload.title?.trim() || payload.slug,
          type: payload.type,
          status: "published",
          ...(payload.siteOrigin ? { siteOrigin: payload.siteOrigin } : {}),
        });
      });
    });
  },
});

export default entriesServerPlugin;
