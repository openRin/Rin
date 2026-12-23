import { MEDIA_RULES } from "./provenance.ts";
import "@openrin/blog-core/events";
import { chunkArray } from "@openrin/db";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { registerMediaServerErrors } from "./i18n/server-errors.ts";
import { setMediaEventEmitter } from "./lib/media-hooks.ts";
import {
  extractReferencedMediaKeys,
  prepareMediaRefSyncStatements,
  syncMediaReferencesSafe,
} from "./lib/media-refs.ts";
import { MEDIA_MIGRATIONS } from "./migrations.ts";
import { mediaEntriesBatchContributor, mediaEntryBatchContributor } from "./server/fast-reader.ts";
import { MEDIA_MCP_TOOLS } from "./server/mcp-tools.ts";
import { handleMediaSettingsUpdated, storageSettingsSection } from "./server/settings.ts";

registerMediaServerErrors();

export { MEDIA_MIGRATIONS };

export const mediaServerPlugin = defineServerPlugin({
  id: "media",
  name: "Media Library",
  description: "Media asset uploads, variants, and storage management",
  defaultEnabled: true,
  ownedTables: ["media_assets", "media_variants", "media_references"],
  migrations: MEDIA_MIGRATIONS,
  inject: { required: ["router"], optional: ["queue", "mcp", "db", "cache"] },
  apply(ctx) {
    setMediaEventEmitter(ctx.emit);
    ctx.onDispose(() => {
      setMediaEventEmitter(null);
    });
    const router = ctx.require("router");
    ctx.onDispose(
      router.lazy("/v1/admin/media", () =>
        import("./server/routes.ts").then((m) => m.createMediaRoutes()),
      ),
    );

    let dbService: { raw: unknown } | null = null;
    ctx.inject(["cache"], (cacheCtx) => {
      const cache = cacheCtx.require("cache");
      if (cache.registerTableProvenance) {
        for (const rule of MEDIA_RULES) cacheCtx.onDispose(cache.registerTableProvenance(rule));
        cacheCtx.onDispose(
          cache.registerTableProvenance({
            table: "media_references",
            ignore: true,
            privateFallback: true,
          }),
        );
      }
      if (cache.registerSettingProvenance) {
        cacheCtx.onDispose(
          cache.registerSettingProvenance({
            keyPrefix: "media.",
            privateFallback: true,
          }),
        );
      }
    });

    ctx.inject(["db"], (dbCtx) => {
      dbService = dbCtx.require("db");
      dbCtx.onDispose(() => {
        dbService = null;
      });
    });
    ctx.on("entry:write-batch", ({ entryId, entrySlug, isNew, body, statements, db: reqDb }) => {
      const targetDb = (reqDb ?? dbService?.raw) as unknown as D1Database | undefined;
      if (!targetDb) return;
      const translations = Array.isArray(body.translations)
        ? (body.translations as Array<{
            title?: string;
            contentMd?: string;
            renderedHtml?: string;
          }>)
        : [];
      const texts: Array<string | null | undefined> = [
        typeof body.coverImage === "string" ? body.coverImage : null,
      ];
      for (const tr of translations) {
        texts.push(tr.contentMd || tr.renderedHtml);
      }
      const rawSlug = typeof body.slug === "string" ? body.slug.trim() : "";
      const safeSlug =
        rawSlug || (entrySlug && !entrySlug.startsWith("__pending_") ? entrySlug : "");
      const refLabel =
        translations.find((t) => typeof t.title === "string" && t.title.trim())?.title?.trim() ||
        safeSlug ||
        String(entryId);
      const stmts = prepareMediaRefSyncStatements(targetDb, "entry", entryId, refLabel, texts, {
        skipDelete: isNew,
        entrySlug: isNew ? entrySlug : undefined,
      });
      if (stmts.length > 0) {
        statements.push(...stmts);
      }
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
        .catch((err) => {
          console.warn("[media] Failed to delete media_references on entry delete:", err);
        });
    });

    ctx.inject(["queue"], (qPluginCtx) => {
      const queue = qPluginCtx.require("queue");
      qPluginCtx.onDispose(
        queue.register(
          "media-compress",
          async (data, qCtx) => {
            if (qCtx.job && (await qCtx.job.isCancelled())) {
              return;
            }
            const assetId = Number(data.assetId);
            const overwrite = data.overwrite === true;
            const jobId = typeof data.jobId === "string" ? data.jobId : undefined;
            if (Number.isFinite(assetId) && assetId > 0) {
              const { compressAssetWithImagesBinding } = await import(
                "./lib/media-compress-images.ts"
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
              if (qCtx.job) {
                if (res.skipped) await qCtx.job.advance("skipped");
                else if (res.ok) await qCtx.job.advance("completed");
                else await qCtx.job.advance("failed", { error: "Media compression failed" });
              }
            }
          },
          {
            pluginId: "media",
            title: "adminMedia.taskCompress",
            permission: "media:upload",
            cacheScope: "none",
            retryable: false,
          },
        ),
      );
      qPluginCtx.onDispose(
        queue.register(
          "media:backfill-refs",
          async (data, qCtx) => {
            const offset = Number(data.offset);
            const rawAfterId = data.afterId;
            const afterId =
              typeof rawAfterId === "number" && Number.isFinite(rawAfterId) && rawAfterId >= 0
                ? rawAfterId
                : undefined;
            const batchSize = Number(data.batchSize);
            const rawStage = typeof data.stage === "string" ? data.stage : "light";
            const { runMediaRefsBackfillChunk } = await import("./lib/media-usage-backfill.ts");
            await runMediaRefsBackfillChunk(
              qCtx.db as unknown as D1Database,
              qCtx.env as unknown as RinEnv,
              Number.isFinite(offset) ? offset : 0,
              Number.isFinite(batchSize) && batchSize > 0 ? batchSize : 10,
              rawStage,
              afterId,
              undefined,
              {
                job: qCtx.job,
                scannedRecords: Number(data.scannedRecords ?? 0),
                indexedRefs: Number(data.indexedRefs ?? 0),
                isFinalAttempt: qCtx.isFinalAttempt,
              },
            );
          },
          {
            pluginId: "media",
            title: "adminMedia.taskBackfillRefs",
            permission: "site:manage",
            cacheScope: "none",
            retryable: false,
          },
        ),
      );
      qPluginCtx.onDispose(
        queue.register(
          "media:rewrite-urls",
          async (data, qCtx) => {
            const { runMediaUrlRewriteChunk } = await import("./lib/media-url-rewrite.ts");
            await runMediaUrlRewriteChunk(
              qCtx.db as unknown as D1Database,
              qCtx.env as unknown as RinEnv,
              data as Record<string, unknown>,
              { isFinalAttempt: qCtx.isFinalAttempt, emit: ctx.emit, job: qCtx.job },
            );
          },
          {
            pluginId: "media",
            title: "adminMedia.taskRewriteUrls",
            permission: "site:manage",
            retryable: false,
          },
        ),
      );
      qPluginCtx.onDispose(
        queue.register(
          "media:batch-delete",
          async (data, qCtx) => {
            const rawIds = Array.isArray(data.assetIds) ? data.assetIds : [];
            const assetIds = rawIds
              .map((id) => Number(id))
              .filter((id) => Number.isInteger(id) && id > 0);
            if (assetIds.length === 0) return;
            const uploaderId =
              typeof data.uploaderId === "number" && Number.isInteger(data.uploaderId)
                ? data.uploaderId
                : undefined;
            const { deleteMediaAssetsChunk } = await import("./lib/media-batch-delete.ts");
            await deleteMediaAssetsChunk(
              qCtx.db as unknown as D1Database,
              qCtx.env as unknown as RinEnv,
              assetIds,
              uploaderId !== undefined ? { uploaderId } : undefined,
            );
          },
          {
            pluginId: "media",
            title: "adminMedia.taskBatchDelete",
            permission: "site:manage",
            cacheScope: "none",
            retryable: false,
          },
        ),
      );
    });

    ctx.on("public:entries-contributors", (list) => [...list, mediaEntriesBatchContributor]);
    ctx.on("public:entry-contributors", (list) => [...list, mediaEntryBatchContributor]);

    ctx.on("admin:settings-sections", (sections) => [...sections, storageSettingsSection]);
    ctx.on("settings:updated", handleMediaSettingsUpdated);

    ctx.on(
      "media:sync-references" as never,
      (async (payload: {
        db: D1Database;
        refKind: string;
        refId: number;
        refLabel: string;
        texts: Iterable<string | null | undefined>;
      }) => {
        await syncMediaReferencesSafe(
          payload.db,
          payload.refKind as never,
          payload.refId,
          payload.refLabel,
          payload.texts,
        );
      }) as never,
    );
    ctx.on(
      "media:store-image" as never,
      (async (payload: {
        context: unknown;
        file: File;
        uploaderId: number | null;
        options?: unknown;
      }) => {
        const { storeUploadedImage } = await import("./lib/media-upload.ts");
        return storeUploadedImage(
          payload.context as never,
          payload.file,
          payload.uploaderId,
          payload.options as never,
        );
      }) as never,
    );
    ctx.on(
      "media:extract-keys" as never,
      ((payload: { texts: Iterable<string | null | undefined> }) =>
        extractReferencedMediaKeys(payload.texts)) as never,
    );
    ctx.on(
      "media:cleanup-unreferenced" as never,
      (async (payload: { db: D1Database; env: RinEnv; assetIds: number[] }) => {
        const { cleanupUnreferencedMediaAssets } = await import("./lib/media-batch-delete.ts");
        return cleanupUnreferencedMediaAssets(payload.db, payload.env, payload.assetIds);
      }) as never,
    );
    ctx.on(
      "media:start-url-rewrite" as never,
      (async (payload: {
        db: D1Database;
        env: RinEnv;
        opts: { targetHost: string; oldHosts?: readonly string[]; siteOrigin?: string };
      }) => {
        const { startMediaUrlRewriteJob } = await import("./lib/media-url-rewrite-job.ts");
        return startMediaUrlRewriteJob(payload.db, payload.env, payload.opts);
      }) as never,
    );

    registerMcpToolList(ctx, MEDIA_MCP_TOOLS);
  },
});

export default mediaServerPlugin;
