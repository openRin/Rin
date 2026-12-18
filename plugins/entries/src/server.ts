import "@openrin/blog-core/events";
import { registerBlogPublicI18n } from "@openrin/blog-core/i18n/public";
import type { SupportedLocale } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import type { RinDatabase } from "@openrin/db";
import { defineServerPlugin, type MarkdownService } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveWorkersAi } from "@openrin/server/bindings";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { createJsonSettingsSection } from "@openrin/server/settings";
import { DEFAULT_AI_CONFIG, type StoredAiConfig } from "@openrin/server/settings-store";
import { ENTRIES_MCP_TOOLS } from "./server/mcp-tools.ts";
import {
  COMPILE_TRANSLATION_TASK,
  compileEntryTranslationTask,
} from "./server/translation-compile.ts";

registerBlogPublicI18n();

const aiSettingsSection = createJsonSettingsSection<StoredAiConfig>({
  id: "ai",
  key: SETTING_KEYS.AI_CONFIG,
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
  ownedTables: ["entries", "entry_translations"],
  inject: { required: ["router"], optional: ["queue", "mcp", "markdown", "notifier"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/entries", () =>
        import("./server/routes-public.ts").then((m) => m.createPublicEntriesRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/entries", () =>
        import("./server/entries.ts").then((m) => m.createEntryRoutes(ctx.emit)),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/ai", () =>
        import("./server/ai.ts").then((m) => m.createAdminAiRoutes()),
      ),
    );

    let markdownService: MarkdownService | null = null;
    ctx.inject(["markdown"], (mdCtx) => {
      markdownService = mdCtx.require("markdown");
      mdCtx.onDispose(() => {
        markdownService = null;
      });
    });

    ctx.inject(["queue"], (qPluginCtx) => {
      const queue = qPluginCtx.require("queue");
      qPluginCtx.onDispose(
        queue.register(COMPILE_TRANSLATION_TASK, async (data, qCtx) => {
          await compileEntryTranslationTask(
            qCtx.db as unknown as RinDatabase,
            data,
            markdownService?.getHooks(),
          );
        }),
      );
      qPluginCtx.onDispose(
        queue.register("ai-translate-entry", async (data, qCtx) => {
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
              },
            );
            if (!res.ok && !res.skipped && !qCtx.isFinalAttempt) {
              throw new Error(res.reason || "AI entry translation failed");
            }
          }
        }),
      );
    });

    ctx.on("admin:settings-sections", (sections) => [...sections, aiSettingsSection]);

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

    ctx.inject(["notifier"], (nCtx) => {
      const notifier = nCtx.require("notifier");
      if (notifier.registerEvent) {
        nCtx.onDispose(
          notifier.registerEvent({
            id: "entry.published",
            name: "Entry Published",
            description: "Triggered when a post or page is published",
            i18n: {
              "zh-CN": { name: "文章发布", description: "发布新文章或页面时触发" },
              "zh-TW": { name: "文章發佈", description: "發佈新文章或頁面時觸發" },
              ja: { name: "記事公開", description: "記事またはページが公開されたときに送信" },
            },
            variables: ["siteName", "title", "entrySlug", "url"],
            defaultTemplate: {
              subject: "[{{siteName}}] New post published: {{title}}",
              body: "A new post has been published: {{title}}\n\nRead it at: {{url}}",
            },
            extractVars(payload, { siteOrigin }) {
              const slug = String(payload.slug ?? "");
              return {
                title: String(payload.title ?? slug),
                entrySlug: slug,
                url: slug ? `${siteOrigin}/post/${slug}` : siteOrigin,
              };
            },
            samplePayload: {
              entryId: 1,
              slug: "hello-rin",
              title: "Hello Rin",
              type: "post",
              status: "published",
            },
          }),
        );
      }
      nCtx.on("entry:after-publish", async (payload) => {
        await notifier.enqueue?.("entry.published", {
          entryId: payload.entryId,
          slug: payload.slug,
          title: payload.slug,
          type: payload.type,
          status: "published",
        });
      });
    });
  },
});

export default entriesServerPlugin;
