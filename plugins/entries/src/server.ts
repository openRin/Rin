import type { SupportedLocale } from "@openrin/contracts";
import type { RinDatabase } from "@openrin/db";
import { defineServerPlugin, type MarkdownService } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { registerPluginMcpTools } from "@openrin/server/mcp-tools";
import { COMPILE_TRANSLATION_TASK, compileEntryTranslationTask } from "./translation-compile.ts";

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

    registerPluginMcpTools(ctx, "entries");
  },
});

export default entriesServerPlugin;
