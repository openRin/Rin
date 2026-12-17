import type { SupportedLocale } from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import type { RinDatabase } from "@openrin/db";
import { defineServerPlugin, type MarkdownService } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveWorkersAi } from "@openrin/server/bindings";
import { registerPluginMcpTools } from "@openrin/server/mcp-tools";
import { createJsonSettingsSection } from "@openrin/server/settings";
import { DEFAULT_AI_CONFIG, type StoredAiConfig } from "@openrin/server/settings-store";
import { COMPILE_TRANSLATION_TASK, compileEntryTranslationTask } from "./translation-compile.ts";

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
  inject: { required: ["router"], optional: ["queue", "mcp", "markdown"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/entries", () =>
        import("@openrin/server/public-entries").then((m) => m.createPublicEntriesRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/entries", () =>
        import("./entries.ts").then((m) => m.createEntryRoutes()),
      ),
    );
    ctx.onDispose(
      router.lazy("/v1/admin/ai", () => import("./ai.ts").then((m) => m.createAdminAiRoutes())),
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
            const { translateEntryToLocale } = await import("@openrin/server/ai-translate");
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

    registerPluginMcpTools(ctx, "entries");
  },
});

export default entriesServerPlugin;
