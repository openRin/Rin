import { chunkArray } from "@openrin/db";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { registerPluginMcpTools } from "@openrin/server/mcp-tools";
import { MEDIA_MIGRATIONS } from "./migrations.ts";

export { MEDIA_MIGRATIONS };

export const mediaServerPlugin = defineServerPlugin({
  id: "media",
  name: "Media Library",
  description: "Media asset uploads, variants, and storage management",
  defaultEnabled: true,
  ownedTables: ["media_assets", "media_variants", "media_references"],
  migrations: MEDIA_MIGRATIONS,
  inject: { required: ["router"], optional: ["queue", "mcp", "db"] },
  apply(ctx) {
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/media", () =>
        import("./routes.ts").then((m) => m.createMediaRoutes()),
      ),
    );

    let dbService: { raw: unknown } | null = null;
    ctx.inject(["db"], (dbCtx) => {
      dbService = dbCtx.require("db");
      dbCtx.onDispose(() => {
        dbService = null;
      });
    });
    ctx.on("entry:after-batch", async ({ action, entryIds, db }) => {
      if (action !== "delete" || entryIds.length === 0) return;
      const targetDb = (db ?? dbService?.raw) as unknown as D1Database | undefined;
      if (!targetDb) return;
      const chunks = chunkArray(entryIds, 80);
      await targetDb
        .batch(
          chunks.map((chunk) =>
            targetDb
              .prepare(
                `DELETE FROM media_references WHERE ref_kind = 'entry' AND ref_id IN (${chunk.map(() => "?").join(", ")})`,
              )
              .bind(...chunk),
          ),
        )
        .catch(() => {});
    });

    ctx.inject(["queue"], (qPluginCtx) => {
      const queue = qPluginCtx.require("queue");
      qPluginCtx.onDispose(
        queue.register("media-compress", async (data, qCtx) => {
          const assetId = Number(data.assetId);
          const overwrite = data.overwrite === true;
          const jobId = typeof data.jobId === "string" ? data.jobId : undefined;
          if (Number.isFinite(assetId) && assetId > 0) {
            const { compressAssetWithImagesBinding } = await import(
              "@openrin/server/media-compress"
            );
            const res = await compressAssetWithImagesBinding(
              qCtx.env as unknown as RinEnv,
              qCtx.db as unknown as D1Database,
              assetId,
              {
                overwrite,
                jobId,
                skipFailureRecord: !qCtx.isFinalAttempt,
              },
            );
            if (!res.ok && !res.skipped && !qCtx.isFinalAttempt) {
              throw new Error("Media compression failed");
            }
          }
        }),
      );
      qPluginCtx.onDispose(
        queue.register("media:backfill-refs", async (data, qCtx) => {
          const offset = Number(data.offset);
          const batchSize = Number(data.batchSize);
          const rawStage = typeof data.stage === "string" ? data.stage : "light";
          const stage =
            rawStage === "moments" || rawStage === "comments" || rawStage === "entries"
              ? rawStage
              : "light";
          const { runMediaRefsBackfillChunk } = await import("@openrin/server/media-usage");
          await runMediaRefsBackfillChunk(
            qCtx.db as unknown as D1Database,
            qCtx.env as unknown as RinEnv,
            Number.isFinite(offset) ? offset : 0,
            Number.isFinite(batchSize) && batchSize > 0 ? batchSize : 10,
            stage,
          );
        }),
      );
      qPluginCtx.onDispose(
        queue.register("media:rewrite-urls", async (data, qCtx) => {
          const { runMediaUrlRewriteChunk } = await import("@openrin/server/media-url-rewrite");
          await runMediaUrlRewriteChunk(
            qCtx.db as unknown as D1Database,
            qCtx.env as unknown as RinEnv,
            data as Record<string, unknown>,
            { isFinalAttempt: qCtx.isFinalAttempt },
          );
        }),
      );
    });

    ctx.on("public:entries-contributors", async (list) => {
      const { mediaEntriesBatchContributor } = await import("./fast-reader.ts");
      return [...list, mediaEntriesBatchContributor];
    });
    ctx.on("public:entry-contributors", async (list) => {
      const { mediaEntryBatchContributor } = await import("./fast-reader.ts");
      return [...list, mediaEntryBatchContributor];
    });

    registerPluginMcpTools(ctx, "media");
  },
});

export default mediaServerPlugin;
