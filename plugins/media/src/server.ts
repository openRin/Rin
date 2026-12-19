import "@openrin/blog-core/events";
import { SETTING_KEYS } from "@openrin/core";
import { chunkArray } from "@openrin/db";
import { defineServerPlugin } from "@openrin/plugin-kernel/server";
import type { RinEnv } from "@openrin/server";
import { resolveMirrorBucket, resolveR2Bucket } from "@openrin/server/bindings";
import { AppError } from "@openrin/server/errors";
import { registerMcpToolList } from "@openrin/server/mcp-helpers";
import { invalidateMetaSettingCaches } from "@openrin/server/meta";
import { createJsonSettingsSection } from "@openrin/server/settings";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { normalizeHttpUrl } from "@openrin/server/storage";
import { registerMediaServerErrors } from "./i18n/server-errors.ts";
import {
  extractReferencedMediaKeys,
  prepareMediaRefSyncStatements,
  syncMediaReferencesSafe,
} from "./lib/media-refs.ts";
import { MEDIA_MIGRATIONS } from "./migrations.ts";
import { mediaEntriesBatchContributor, mediaEntryBatchContributor } from "./server/fast-reader.ts";
import { MEDIA_MCP_TOOLS } from "./server/mcp-tools.ts";

registerMediaServerErrors();

export { MEDIA_MIGRATIONS };

const storageSettingsSection = createJsonSettingsSection<StoredStorageConfig>({
  id: "storage",
  key: SETTING_KEYS.STORAGE_S3,
  defaults: DEFAULT_STORAGE_S3,
  secretField: "s3SecretAccessKey",
  toAdmin(stored, env) {
    const r2 = resolveR2Bucket(env);
    return {
      s3Endpoint: stored.s3Endpoint,
      s3Bucket: stored.s3Bucket,
      s3Region: stored.s3Region,
      s3AccessHost: stored.s3AccessHost,
      s3AccessKeyId: stored.s3AccessKeyId,
      s3ForcePathStyle: stored.s3ForcePathStyle,
      s3Folder: stored.s3Folder ?? "",
      hasSecretKey: Boolean(stored.s3SecretAccessKey),
      r2Bound: Boolean(r2),
      r2BindingName: r2?.bindingName ?? null,
    };
  },
  fromInput(input, env, reqUrl) {
    const value: StoredStorageConfig = {
      s3Endpoint: normalizeHttpUrl(String(input.s3Endpoint ?? "")),
      s3Bucket: String(input.s3Bucket ?? "").trim(),
      s3Region: String(input.s3Region ?? "").trim(),
      s3AccessHost: normalizeHttpUrl(String(input.s3AccessHost ?? "")),
      s3AccessKeyId: String(input.s3AccessKeyId ?? "").trim(),
      s3ForcePathStyle: Boolean(input.s3ForcePathStyle),
      s3Folder: String(input.s3Folder ?? "").trim(),
      s3SecretAccessKey: String(input.s3SecretAccessKey ?? "").trim(),
    };
    if (resolveMirrorBucket(env) && value.s3AccessHost) {
      let mediaOrigin = "";
      let siteOrigin = "";
      try {
        mediaOrigin = new URL(value.s3AccessHost).origin.toLowerCase();
        siteOrigin = new URL(env.SITE_ORIGIN?.trim() || reqUrl).origin.toLowerCase();
      } catch {
        // Invalid URLs will be handled or normalized elsewhere
      }
      if (mediaOrigin && siteOrigin && mediaOrigin === siteOrigin) {
        throw AppError.raw(
          "VALIDATION_ERROR",
          400,
          "Media public host (s3AccessHost) must use a separate origin from the static mirror site origin",
        );
      }
    }
    return value;
  },
  afterWrite({ env }) {
    invalidateMetaSettingCaches((env as unknown as RinEnv).DB);
  },
});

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
        import("./server/routes.ts").then((m) => m.createMediaRoutes()),
      ),
    );

    let dbService: { raw: unknown } | null = null;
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
          }
        }),
      );
      qPluginCtx.onDispose(
        queue.register("media:backfill-refs", async (data, qCtx) => {
          const offset = Number(data.offset);
          const rawAfterId = data.afterId;
          const afterId =
            typeof rawAfterId === "number" && Number.isFinite(rawAfterId) && rawAfterId >= 0
              ? rawAfterId
              : undefined;
          const batchSize = Number(data.batchSize);
          const rawStage = typeof data.stage === "string" ? data.stage : "light";
          const stage =
            rawStage === "moments" || rawStage === "comments" || rawStage === "entries"
              ? rawStage
              : "light";
          const { runMediaRefsBackfillChunk } = await import("./lib/media-usage-backfill.ts");
          await runMediaRefsBackfillChunk(
            qCtx.db as unknown as D1Database,
            qCtx.env as unknown as RinEnv,
            Number.isFinite(offset) ? offset : 0,
            Number.isFinite(batchSize) && batchSize > 0 ? batchSize : 10,
            stage,
            afterId,
          );
        }),
      );
      qPluginCtx.onDispose(
        queue.register("media:rewrite-urls", async (data, qCtx) => {
          const { runMediaUrlRewriteChunk } = await import("./lib/media-url-rewrite.ts");
          await runMediaUrlRewriteChunk(
            qCtx.db as unknown as D1Database,
            qCtx.env as unknown as RinEnv,
            data as Record<string, unknown>,
            { isFinalAttempt: qCtx.isFinalAttempt },
          );
        }),
      );
      qPluginCtx.onDispose(
        queue.register("media:batch-delete", async (data, qCtx) => {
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
        }),
      );
    });

    ctx.on("public:entries-contributors", (list) => [...list, mediaEntriesBatchContributor]);
    ctx.on("public:entry-contributors", (list) => [...list, mediaEntryBatchContributor]);

    ctx.on("admin:settings-sections", (sections) => [...sections, storageSettingsSection]);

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
