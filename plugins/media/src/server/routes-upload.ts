import { Buffer } from "node:buffer";
import {
  MEDIA_VARIANT_PRESETS,
  type MediaVariantPreset,
  UploadMediaJsonSchema,
  v,
} from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { isGenericBinaryMime, sniffImageMimeFromBytes } from "@openrin/server/image-mime";
import { parseIdParam, safeFetchRemoteBytes } from "@openrin/server/utils";
import { storeMediaVariants } from "../lib/media-compress-variants.ts";
import { MAX_UPLOAD_BYTES, normalizeBlurHash, normalizeMime } from "../lib/media-constants.ts";
import { storeUploadedImage } from "../lib/media-upload.ts";
import {
  assertContentLengthWithin,
  assertValidVariantFile,
  loadOwnedMediaAssetWithS3,
  parsePositiveDim,
  parseS3Config,
  parseVariantsFromBody,
} from "./storage-helpers.ts";

export function registerMediaUploadRoutes(app: Router<ServerEnv>): void {
  app.post("/upload", async (c) => {
    const user = c.get("user")!;
    const contentType = c.req.header("content-type") ?? "";

    if (contentType.includes("application/json")) {
      assertContentLengthWithin(c.req.header("content-length"), MAX_UPLOAD_BYTES * 2);
      let jsonBody: unknown;
      try {
        jsonBody = await c.req.json();
      } catch {
        throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
      }
      const parsed = v.safeParse(UploadMediaJsonSchema, jsonBody);
      if (!parsed.success) {
        throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
      }
      const input = parsed.output;
      if (!input.dataBase64 && !input.sourceUrl) {
        throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
      }

      let bytes: Uint8Array;
      let fallbackMime = normalizeMime(input.mimeType);
      let filename = input.filename?.trim() || "upload.png";

      if (input.dataBase64) {
        let b64 = input.dataBase64.trim();
        const dataUriMatch = /^data:([^;,]+);base64,(.+)$/i.exec(b64);
        if (dataUriMatch) {
          if (!fallbackMime) fallbackMime = dataUriMatch[1]!.trim().toLowerCase();
          b64 = dataUriMatch[2]!;
        }
        try {
          const cleanB64 = b64.replace(/\s+/g, "");
          if (!cleanB64 || cleanB64.length * 0.75 > MAX_UPLOAD_BYTES + 4) {
            throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
          }
          const decoded = Buffer.from(cleanB64, "base64");
          if (decoded.byteLength === 0 || decoded.byteLength > MAX_UPLOAD_BYTES) {
            throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
          }
          bytes = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
        } catch (err) {
          if (err instanceof AppError) throw err;
          throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
        }
      } else {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(input.sourceUrl!);
        } catch {
          throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
        }
        const { bytes: fetchedBytes, contentType: remoteCt } = await safeFetchRemoteBytes(
          input.sourceUrl!,
          { maxBytes: MAX_UPLOAD_BYTES },
        ).catch(() => {
          throw new AppError("BAD_REQUEST", 400, "media.uploadFailed");
        });
        if (fetchedBytes.byteLength === 0) {
          throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
        }
        if (!fallbackMime) {
          fallbackMime = normalizeMime(remoteCt);
        }
        bytes = fetchedBytes;
        if (!input.filename) {
          const lastSeg = parsedUrl.pathname.split("/").pop();
          if (lastSeg) filename = lastSeg;
        }
      }

      const sniffed = sniffImageMimeFromBytes(bytes.subarray(0, 16));
      const mimeType =
        sniffed?.mimeType ?? (fallbackMime === "image/svg+xml" ? "image/svg+xml" : fallbackMime);
      if (!mimeType) {
        throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
      }

      const rawBlurhash =
        jsonBody && typeof jsonBody === "object"
          ? (jsonBody as Record<string, unknown>).blurhash
          : undefined;
      const fileBytes =
        bytes.buffer instanceof ArrayBuffer &&
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength
          ? bytes.buffer
          : bytes.slice();
      const file = new File([fileBytes], filename, { type: mimeType });
      const item = await storeUploadedImage(c, file, user.id, {
        width: input.width,
        height: input.height,
        blurhash: normalizeBlurHash(rawBlurhash),
      });
      return c.json({ item }, 201);
    }

    assertContentLengthWithin(c.req.header("content-length"), MAX_UPLOAD_BYTES * 2);
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      throw new AppError("VALIDATION_ERROR", 400, "media.fileFieldRequired");
    }
    const width = parsePositiveDim(body.width);
    const height = parsePositiveDim(body.height);
    const blurhash = normalizeBlurHash(body.blurhash);
    const skipAutoCompress = body.skipAutoCompress === "1" || body.skipAutoCompress === "true";
    const pregeneratedVariants = await parseVariantsFromBody(body);
    const item = await storeUploadedImage(c, file, user.id, {
      width,
      height,
      blurhash,
      pregeneratedVariants,
      skipAutoCompress,
    });
    return c.json({ item }, 201);
  });

  app.post("/:id/variants", async (c) => {
    const user = c.get("user")!;
    const id = parseIdParam(c, "id", "media.invalidId");
    const db = c.get("db");

    const { asset, rawS3Json } = await loadOwnedMediaAssetWithS3(db, id, user);

    assertContentLengthWithin(c.req.header("content-length"), MAX_UPLOAD_BYTES * 2);
    const body = await c.req.parseBody();
    const incoming = await parseVariantsFromBody(body);
    if (incoming.length === 0 && body.file instanceof File && typeof body.preset === "string") {
      const preset = body.preset as MediaVariantPreset;
      if (MEDIA_VARIANT_PRESETS.some((p) => p.preset === preset)) {
        const mimeType = assertValidVariantFile(body.file);
        const w = parsePositiveDim(body.width) ?? 320;
        const h = parsePositiveDim(body.height) ?? w;
        incoming.push({
          preset,
          width: w,
          height: h,
          bytes: new Uint8Array(await body.file.arrayBuffer()),
          mimeType,
        });
      }
    }

    const s3Cfg = parseS3Config(rawS3Json);

    const rawDetectedMime =
      typeof body.detectedMimeType === "string" ? normalizeMime(body.detectedMimeType) : "";
    const validDetectedMime =
      rawDetectedMime &&
      isGenericBinaryMime(asset.mime_type) &&
      ["image/gif", "image/png", "image/jpeg", "image/webp", "image/avif"].includes(rawDetectedMime)
        ? rawDetectedMime
        : undefined;

    const variants = await storeMediaVariants(c.env, db, asset, incoming, {
      s3Cfg,
      sourceWidth: parsePositiveDim(body.sourceWidth),
      sourceHeight: parsePositiveDim(body.sourceHeight),
      detectedMimeType: validDetectedMime,
    });

    return c.json({ ok: true, variants });
  });
}
