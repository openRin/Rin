import "@openrin/blog-core/events";
import type {} from "@openrin/blog-core/i18n";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { AI_SUMMARY_CONFIG_SCHEMA } from "./config.ts";

export { AI_SUMMARY_CONFIG_SCHEMA };

export interface AiSummaryConfig extends Record<string, unknown> {
  autoSummarizeOnPublish?: boolean;
}

export default defineServerPlugin<AiSummaryConfig>({
  id: "ai-summary",
  name: "AI Summary",
  description: "OpenAI-compatible entry summaries and translation via Cloudflare Queue",
  defaultEnabled: false,
  configSchema: AI_SUMMARY_CONFIG_SCHEMA,
  inject: { required: ["queue", "ai"], optional: ["db", "router"] },
  apply(ctx, config) {
    const queue = ctx.require("queue");

    ctx.inject(["router"], (rCtx) => {
      const router = rCtx.require("router");
      rCtx.onDispose(
        router.lazy("/v1/admin/entries", () =>
          import("./server/routes.ts").then((m) => m.createAiSummaryRoutes()),
        ),
      );
    });

    ctx.onDispose(
      queue.register(
        "ai-summary",
        async (data, qCtx) => {
          const entryId = Number(data.entryId);
          const locale = typeof data.locale === "string" ? data.locale : undefined;
          if (Number.isFinite(entryId) && entryId > 0) {
            const { generateAiSummaryForEntry } = await import("./server/generate.ts");
            const res = await generateAiSummaryForEntry(
              qCtx.db as unknown as D1Database,
              entryId,
              locale,
              undefined,
              "en",
              qCtx.env as unknown as RinEnv,
            );
            if (res.skipped) {
              await qCtx.job?.advance("skipped", { cacheScope: "none" });
              return;
            }
            if (!res.ok) {
              const reason = res.reason || "AI summary generation failed";
              if (!qCtx.isFinalAttempt || !qCtx.job) {
                throw new Error(reason);
              }
              await qCtx.job.advance("failed", { error: reason, cacheScope: "none" });
              return;
            }
            if (qCtx.job) {
              await qCtx.job.advance("completed", {
                cacheScope: res.published ? `entry:${entryId}` : "none",
              });
            }
          }
        },
        {
          pluginId: "ai-summary",
          title: "Generate AI summary",
          permission: "entries:manage:any",
          cacheScope: (data) => {
            const id = Number(data.entryId);
            return Number.isInteger(id) && id > 0 ? `entry:${id}` : null;
          },
          retryable: true,
        },
      ),
    );

    if (config.autoSummarizeOnPublish) {
      let dbService: { raw: unknown } | null = null;
      ctx.inject(["db"], (dbCtx) => {
        dbService = dbCtx.require("db");
        dbCtx.onDispose(() => {
          dbService = null;
        });
      });
      ctx.on("entry:after-publish", async (payload) => {
        const db = (payload.db ?? dbService?.raw) as unknown as D1Database | undefined;
        if (!db) return;
        const { generateAiSummaryForEntry } = await import("./server/generate.ts");
        await generateAiSummaryForEntry(
          db,
          payload.entryId,
          undefined,
          undefined,
          "en",
          payload.env as RinEnv | undefined,
        ).catch((err) => {
          console.error(
            `[ai-summary] autoSummarizeOnPublish failed for entry ${payload.entryId}:`,
            err,
          );
        });
      });
    }

    ctx.on(
      "ai-summary:generate" as never,
      (async (payload: {
        db: D1Database;
        entryId: number;
        locale?: string;
        override?: { title?: string; contentMd?: string };
        requestLocale?: string;
        env?: RinEnv;
      }) => {
        const { generateAiSummaryForEntry } = await import("./server/generate.ts");
        return generateAiSummaryForEntry(
          payload.db,
          payload.entryId,
          payload.locale,
          payload.override,
          payload.requestLocale as never,
          payload.env,
        );
      }) as never,
    );
  },
});
