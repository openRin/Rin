import type { SupportedLocale } from "@openrin/contracts";
import type { PluginConfigSchema } from "@openrin/plugin-kernel/schema";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import { generateAiSummaryForEntry } from "../../ai-summary.ts";
import { translateEntryToLocale } from "../../ai-translate-entry.ts";
import type { RinEnv } from "../../env.ts";

export const AI_SUMMARY_CONFIG_SCHEMA: PluginConfigSchema = [
  {
    key: "autoSummarizeOnPublish",
    label: "Auto-summarize on publish",
    description: "Automatically enqueue an AI summary when a post is published",
    type: "boolean",
    defaultValue: false,
  },
];

export interface AiSummaryConfig extends Record<string, unknown> {
  autoSummarizeOnPublish?: boolean;
}

export const aiSummaryServerPlugin = defineServerPlugin<AiSummaryConfig>({
  id: "ai-summary",
  name: "AI Summary",
  description: "OpenAI-compatible entry summaries and translation via Queue or waitUntil",
  defaultEnabled: false,
  configSchema: AI_SUMMARY_CONFIG_SCHEMA,
  inject: ["queue", "ai"],
  apply(ctx, config) {
    const queue = ctx.require("queue");

    ctx.onDispose(
      queue.register("ai-summary", async (data, qCtx) => {
        const entryId = Number(data.entryId);
        const locale = typeof data.locale === "string" ? data.locale : undefined;
        if (Number.isFinite(entryId) && entryId > 0) {
          await generateAiSummaryForEntry(
            qCtx.db as unknown as D1Database,
            entryId,
            locale,
            undefined,
            "en",
            qCtx.env as unknown as RinEnv,
          );
        }
      }),
    );

    ctx.onDispose(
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

    if (config.autoSummarizeOnPublish) {
      ctx.on("entry:after-publish", async ({ entryId }) => {
        const db = ctx.require("db").raw as unknown as D1Database;
        await generateAiSummaryForEntry(db, entryId, undefined, undefined, "en").catch(() => {});
      });
    }
  },
});

export default aiSummaryServerPlugin;
