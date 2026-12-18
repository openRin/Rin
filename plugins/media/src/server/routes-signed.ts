import {
  buildVariantStorageKey,
  type CompleteMediaUploadResponse,
  CompleteMediaUploadSchema,
  type InferOutput,
  isCompressibleImageMime,
  type MediaAssetDTO,
  type MediaVariantDTO,
  type PresignedMediaVariantTargetDTO,
  type PresignMediaUploadResponse,
  v,
} from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import { insertRow, prepInsert, type TableRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { resolveImagesBinding, resolveR2Bucket } from "@openrin/server/bindings";
import { getOrCreateSigningSecret } from "@openrin/server/crypto";
import { AppError, validateJson } from "@openrin/server/errors";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import {
  buildPublicBlobUrl,
  createPresignedS3PutUrl,
  headStorageObject,
  joinStorageKey,
} from "@openrin/server/storage";
import { enqueueTask } from "@openrin/server/task-queue";
import { toMediaVariantDto } from "../lib/media-compress-job.ts";
import {
  ALLOWED_IMAGE_MIME_TO_EXT,
  MAX_SVG_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  toMediaDto,
} from "../lib/media-constants.ts";
import {
  type CompleteUploadPayload,
  type SignedPutPayload,
  signMediaToken,
  verifyMediaToken,
} from "./routes-signed-token.ts";

export { registerMediaSignedPutRoute } from "./routes-signed-token.ts";

const SIGNED_UPLOAD_TTL_SEC = 600;
const ALLOWED_VARIANT_MIMES = new Set(["image/webp", "image/avif", "image/jpeg", "image/png"]);

const PresignVariantBodySchema = v.object({
  preset: v.picklist(["sm", "md", "lg"]),
  width: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(16384)),
  height: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(16384)),
  contentType: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120)),
  sizeBytes: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_UPLOAD_BYTES)),
});

const PresignUploadBodySchema = v.object({
  filename: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(255))),
  contentType: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120)),
  sizeBytes: v.pipe(v.number(), v.integer(), v.minValue(1)),
  width: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(16384))),
  height: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(16384))),
  variants: v.optional(v.array(PresignVariantBodySchema)),
});

export function registerMediaPresignRoutes(app: Router<ServerEnv>): void {
  app.post(
    "/presign",
    validateJson(PresignUploadBodySchema, "media.fileFieldRequired"),
    async (c) => {
      const user = c.get("user")!;
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof PresignUploadBodySchema>>("json");
      const contentType = input.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
      const ext = ALLOWED_IMAGE_MIME_TO_EXT[contentType];
      if (!ext) {
        throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
      }

      const isSvg = contentType === "image/svg+xml";
      const maxBytes = isSvg ? MAX_SVG_UPLOAD_BYTES : MAX_UPLOAD_BYTES;
      if (input.sizeBytes <= 0 || input.sizeBytes > maxBytes) {
        throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
      }

      const r2 = resolveR2Bucket(c.env);
      const s3Cfg = await readSetting<StoredStorageConfig>(
        db,
        SETTING_KEYS.STORAGE_S3,
        DEFAULT_STORAGE_S3,
      );
      const hasS3 = Boolean(
        s3Cfg?.s3Endpoint && s3Cfg.s3Bucket && s3Cfg.s3AccessKeyId && s3Cfg.s3SecretAccessKey,
      );
      if (!r2 && !hasS3) {
        throw new AppError("BAD_REQUEST", 400, "media.storageNotConfigured");
      }

      const now = new Date();
      const yyyy = now.getUTCFullYear();
      const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
      const key = joinStorageKey(
        s3Cfg?.s3Folder ?? "",
        `uploads/${yyyy}/${mm}/${crypto.randomUUID()}.${ext}`,
      );
      const backend: "r2" | "s3" = r2 ? "r2" : "s3";
      const useS3Presigned = !r2 && hasS3 && !isSvg;
      const secret = await getOrCreateSigningSecret(db, c.env.JWT_SECRET, c.env.DB);
      const exp = Math.floor(Date.now() / 1000) + SIGNED_UPLOAD_TTL_SEC;
      const expiresAt = new Date(exp * 1000).toISOString();

      let uploadUrl: string;
      let publicUrl: string;
      let headers: Record<string, string>;

      if (useS3Presigned) {
        const signed = await createPresignedS3PutUrl(
          s3Cfg,
          key,
          contentType,
          SIGNED_UPLOAD_TTL_SEC,
        );
        uploadUrl = signed.uploadUrl;
        publicUrl = signed.publicUrl;
        headers = signed.headers;
      } else {
        const putToken = await signMediaToken<SignedPutPayload>(
          { kind: "put", key, contentType, maxBytes, isSvg, exp },
          secret,
        );
        uploadUrl = `/api/v1/admin/media/signed-put/${putToken}`;
        publicUrl = buildPublicBlobUrl(s3Cfg, key);
        headers = { "Content-Type": contentType };
      }

      const variants: PresignedMediaVariantTargetDTO[] = [];
      const completeVariants: CompleteUploadPayload["variants"] = [];
      for (const vSpec of input.variants ?? []) {
        const vMime = vSpec.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
        if (!ALLOWED_VARIANT_MIMES.has(vMime)) {
          throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
        }
        const vKey = buildVariantStorageKey(key, vSpec.preset);
        let vUploadUrl: string;
        let vPublicUrl: string;
        let vHeaders: Record<string, string>;
        if (useS3Presigned) {
          const signedV = await createPresignedS3PutUrl(s3Cfg, vKey, vMime, SIGNED_UPLOAD_TTL_SEC);
          vUploadUrl = signedV.uploadUrl;
          vPublicUrl = signedV.publicUrl;
          vHeaders = signedV.headers;
        } else {
          const vPutToken = await signMediaToken<SignedPutPayload>(
            {
              kind: "put",
              key: vKey,
              contentType: vMime,
              maxBytes: MAX_UPLOAD_BYTES,
              isSvg: false,
              exp,
            },
            secret,
          );
          vUploadUrl = `/api/v1/admin/media/signed-put/${vPutToken}`;
          vPublicUrl = buildPublicBlobUrl(s3Cfg, vKey);
          vHeaders = { "Content-Type": vMime };
        }
        variants.push({
          preset: vSpec.preset,
          width: vSpec.width,
          height: vSpec.height,
          contentType: vMime,
          sizeBytes: vSpec.sizeBytes,
          uploadUrl: vUploadUrl,
          headers: vHeaders,
          key: vKey,
          url: vPublicUrl,
        });
        completeVariants.push({
          preset: vSpec.preset,
          key: vKey,
          url: vPublicUrl,
          width: vSpec.width,
          height: vSpec.height,
          contentType: vMime,
        });
      }

      const completeToken = await signMediaToken<CompleteUploadPayload>(
        {
          kind: "complete",
          uploaderId: user.id,
          key,
          url: publicUrl,
          contentType,
          backend,
          width: input.width,
          height: input.height,
          variants: completeVariants,
          exp,
        },
        secret,
      );

      return c.json({
        mode: useS3Presigned ? "s3-presigned" : "worker-signed",
        uploadUrl,
        headers,
        key,
        url: publicUrl,
        expiresAt,
        completeToken,
        variants,
      } satisfies PresignMediaUploadResponse);
    },
  );

  app.post(
    "/complete",
    validateJson(CompleteMediaUploadSchema, "media.fileFieldRequired"),
    async (c) => {
      const user = c.get("user")!;
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof CompleteMediaUploadSchema>>("json");
      const secret = await getOrCreateSigningSecret(db, c.env.JWT_SECRET, c.env.DB);
      const payload = await verifyMediaToken<CompleteUploadPayload>(input.completeToken, secret);
      if (payload?.kind !== "complete" || payload.uploaderId !== user.id) {
        throw new AppError("UNAUTHORIZED", 401, "auth.required");
      }

      const s3Cfg =
        payload.backend === "s3"
          ? await readSetting<StoredStorageConfig>(db, SETTING_KEYS.STORAGE_S3, DEFAULT_STORAGE_S3)
          : null;
      const head = await headStorageObject(c.env, s3Cfg, payload.key, payload.backend);
      if (!head) {
        throw new AppError("BAD_REQUEST", 400, "media.uploadFailed");
      }

      const nowIso = new Date().toISOString();
      const inserted = await insertRow(db, "media_assets", {
        key: payload.key,
        url: payload.url,
        mime_type: payload.contentType,
        size_bytes: head.sizeBytes,
        ...(payload.width ? { width: payload.width } : {}),
        ...(payload.height ? { height: payload.height } : {}),
        storage_backend: payload.backend,
        uploader_id: user.id,
        created_at: nowIso,
      });

      const dto: MediaAssetDTO = toMediaDto(inserted);

      if (payload.variants.length > 0) {
        const variantStmts: D1PreparedStatement[] = [];
        const heads = await Promise.all(
          payload.variants.map((v) => headStorageObject(c.env, s3Cfg, v.key, payload.backend)),
        );
        for (let i = 0; i < payload.variants.length; i++) {
          const v = payload.variants[i]!;
          const vh = heads[i];
          if (!vh) continue;
          variantStmts.push(
            prepInsert(
              db,
              "media_variants",
              {
                asset_id: inserted.id,
                preset: v.preset,
                width: v.width,
                height: v.height,
                key: v.key,
                url: v.url,
                mime_type: v.contentType,
                size_bytes: vh.sizeBytes,
                created_at: nowIso,
              },
              { returning: true },
            ),
          );
        }
        if (variantStmts.length > 0) {
          const results = await db.batch(variantStmts);
          const variantsDto: MediaVariantDTO[] = [];
          for (const res of results) {
            const row = res.results?.[0] as TableRow<"media_variants"> | undefined;
            if (row) variantsDto.push(toMediaVariantDto(row));
          }
          dto.variants = variantsDto.sort((a, b) => a.width - b.width);
        }
      } else if (
        resolveImagesBinding(c.env) &&
        isCompressibleImageMime(payload.contentType, { allowAnimated: true })
      ) {
        await enqueueTask(c.env, {
          type: "media-compress",
          data: { assetId: inserted.id, overwrite: false },
        });
      }

      return c.json({ item: dto } satisfies CompleteMediaUploadResponse, 201);
    },
  );
}
