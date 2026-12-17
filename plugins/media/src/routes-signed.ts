import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import {
  buildVariantStorageKey,
  type CompleteMediaUploadResponse,
  CompleteMediaUploadSchema,
  type InferOutput,
  isCompressibleImageMime,
  type MediaAssetDTO,
  type MediaVariantDTO,
  type MediaVariantPreset,
  type PresignedMediaVariantTargetDTO,
  type PresignMediaUploadResponse,
  PresignMediaUploadSchema,
} from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import { insertRow, prepInsert, type TableRow } from "@openrin/db";
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { resolveImagesBinding, resolveR2Bucket } from "@openrin/server/bindings";
import { getOrCreateSigningSecret } from "@openrin/server/crypto";
import { AppError, validateJson } from "@openrin/server/errors";
import { toMediaVariantDto } from "@openrin/server/media-compress";
import {
  ALLOWED_IMAGE_MIME_TO_EXT,
  MAX_SVG_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  toMediaDto,
} from "@openrin/server/media-upload";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import {
  buildPublicBlobUrl,
  createPresignedS3PutUrl,
  headStorageObject,
  joinStorageKey,
  putStorageObjectStream,
} from "@openrin/server/storage";
import { enqueueTask } from "@openrin/server/task-queue";

const SIGNED_UPLOAD_TTL_SEC = 600;
const ALLOWED_VARIANT_MIMES = new Set(["image/webp", "image/avif", "image/jpeg", "image/png"]);

interface SignedPutPayload {
  kind: "put";
  key: string;
  contentType: string;
  maxBytes: number;
  isSvg: boolean;
  exp: number;
}

interface CompleteUploadPayload {
  kind: "complete";
  uploaderId: number;
  key: string;
  url: string;
  contentType: string;
  backend: "r2" | "s3";
  width?: number;
  height?: number;
  variants: Array<{
    preset: MediaVariantPreset;
    key: string;
    url: string;
    width: number;
    height: number;
    contentType: string;
  }>;
  exp: number;
}

async function signToken<T extends object>(payload: T, secret: string): Promise<string> {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(secret, "utf8"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, Buffer.from(body, "utf8"));
  const sigB64 = Buffer.from(sig).toString("base64url");
  return `${body}.${sigB64}`;
}

async function verifyToken<T extends { exp: number }>(
  token: string,
  secret: string,
): Promise<T | null> {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      Buffer.from(secret, "utf8"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const expected = new Uint8Array(
      await crypto.subtle.sign("HMAC", key, Buffer.from(body, "utf8")),
    );
    const actual = new Uint8Array(Buffer.from(sigB64, "base64url"));
    if (expected.byteLength !== actual.byteLength || !timingSafeEqual(expected, actual)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
    if (!parsed || typeof parsed.exp !== "number" || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function registerMediaSignedPutRoute(app: Router<ServerEnv>): void {
  app.put("/signed-put/:token", async (c) => {
    const token = c.req.param("token");
    const secret = await getOrCreateSigningSecret(c.get("db"), c.env.JWT_SECRET, c.env.DB);
    const payload = await verifyToken<SignedPutPayload>(token, secret);
    if (!payload || payload.kind !== "put") {
      throw new AppError("UNAUTHORIZED", 401, "auth.required");
    }

    const lenHeader = Number.parseInt(c.req.header("content-length") ?? "", 10);
    if (Number.isFinite(lenHeader) && lenHeader > payload.maxBytes) {
      throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
    }

    const s3Cfg = resolveR2Bucket(c.env)
      ? null
      : await readSetting<StoredStorageConfig>(
          c.get("db"),
          SETTING_KEYS.STORAGE_S3,
          DEFAULT_STORAGE_S3,
        );

    if (payload.isSvg) {
      const buf = new Uint8Array(await c.req.raw.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > payload.maxBytes) {
        throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
      }
      const sanitizedSvg = (await sanitizeRenderedHtml(Buffer.from(buf).toString("utf8"))).trim();
      if (!/<svg\b/i.test(sanitizedSvg)) {
        throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
      }
      await putStorageObjectStream(
        c.env,
        s3Cfg,
        payload.key,
        Buffer.from(sanitizedSvg, "utf8"),
        payload.contentType,
      );
      return c.json({ ok: true, key: payload.key });
    }

    if (!c.req.raw.body) {
      throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
    }

    await putStorageObjectStream(c.env, s3Cfg, payload.key, c.req.raw.body, payload.contentType);
    return c.json({ ok: true, key: payload.key });
  });
}

export function registerMediaPresignRoutes(app: Router<ServerEnv>): void {
  app.post(
    "/presign",
    validateJson(PresignMediaUploadSchema, "media.fileFieldRequired"),
    async (c) => {
      const user = c.get("user")!;
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof PresignMediaUploadSchema>>("json");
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
        const putToken = await signToken<SignedPutPayload>(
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
          const vPutToken = await signToken<SignedPutPayload>(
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

      const completeToken = await signToken<CompleteUploadPayload>(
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
      const payload = await verifyToken<CompleteUploadPayload>(input.completeToken, secret);
      if (!payload || payload.kind !== "complete" || payload.uploaderId !== user.id) {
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
        const variantSizes: number[] = [];
        const heads = await Promise.all(
          payload.variants.map((v) => headStorageObject(c.env, s3Cfg, v.key, payload.backend)),
        );
        for (let i = 0; i < payload.variants.length; i++) {
          const v = payload.variants[i]!;
          const vh = heads[i];
          if (!vh) continue;
          variantSizes.push(vh.sizeBytes);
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
