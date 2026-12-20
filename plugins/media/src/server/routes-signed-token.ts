import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import type { MediaVariantPreset } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import { sanitizeSvg } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { resolveR2Bucket } from "@openrin/server/bindings";
import { getOrCreateSigningSecret } from "@openrin/server/crypto";
import { AppError } from "@openrin/server/errors";
import { sniffImageMimeFromBytes } from "@openrin/server/image-mime";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { putStorageObjectStream } from "@openrin/server/storage";
import { normalizeMime } from "../lib/media-constants.ts";

export interface SignedPutPayload {
  kind: "put";
  key: string;
  contentType: string;
  maxBytes: number;
  isSvg: boolean;
  exp: number;
}

export interface CompleteUploadPayload {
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

export async function signMediaToken<T extends object>(
  payload: T,
  secret: string,
): Promise<string> {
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

export async function verifyMediaToken<T extends { exp: number }>(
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

const SNIFF_BYTES_LENGTH = 16;

function normalizeExpectedMime(raw: string): string {
  const base = normalizeMime(raw);
  if (base === "image/jpg") return "image/jpeg";
  if (base === "image/vnd.microsoft.icon") return "image/x-icon";
  return base;
}

function assertCompatibleImageMagicBytes(head: Uint8Array, expectedMime: string): void {
  if (!expectedMime.startsWith("image/")) return;
  const detected = sniffImageMimeFromBytes(head);
  if (!detected || detected.mimeType !== expectedMime) {
    throw new AppError("VALIDATION_ERROR", 400, "media.unsupportedFileType");
  }
}

function extractHeadBytes(chunks: Uint8Array[], limit = SNIFF_BYTES_LENGTH): Uint8Array {
  if (chunks.length === 1) {
    const first = chunks[0]!;
    return first.byteLength <= limit ? first : first.subarray(0, limit);
  }
  const totalAvailable = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(Math.min(limit, totalAvailable));
  let offset = 0;
  for (const chunk of chunks) {
    const take = Math.min(chunk.byteLength, out.byteLength - offset);
    if (take <= 0) break;
    out.set(chunk.subarray(0, take), offset);
    offset += take;
  }
  return out;
}

function concatUint8Arrays(chunks: Uint8Array[], totalLength: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Stream-reads the incoming request body up to `maxBytes` without unbounded buffering.
 * Cancels the stream immediately with HTTP 413 if received bytes exceed `maxBytes`,
 * and sniffs leading magic bytes for non-SVG image uploads as soon as enough bytes arrive.
 */
async function readSignedPutBody(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  expectedNonSvgMime?: string,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let sniffed = false;
  let cancelled = false;

  const cancelReader = async () => {
    if (cancelled) return;
    cancelled = true;
    await reader.cancel().catch(() => {});
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await cancelReader();
        throw new AppError("VALIDATION_ERROR", 413, "media.fileSizeRange");
      }
      chunks.push(value);
      if (expectedNonSvgMime && !sniffed && total >= SNIFF_BYTES_LENGTH) {
        sniffed = true;
        assertCompatibleImageMagicBytes(extractHeadBytes(chunks), expectedNonSvgMime);
      }
    }
  } catch (err) {
    await cancelReader();
    throw err;
  }

  if (total === 0) {
    throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
  }

  const bytes = concatUint8Arrays(chunks, total);
  if (expectedNonSvgMime && !sniffed) {
    assertCompatibleImageMagicBytes(bytes.subarray(0, SNIFF_BYTES_LENGTH), expectedNonSvgMime);
  }
  return bytes;
}

export function registerMediaSignedPutRoute(app: Router<ServerEnv>): void {
  app.put("/signed-put/:token", async (c) => {
    const token = c.req.param("token");
    const secret = await getOrCreateSigningSecret(c.get("db"), c.env.JWT_SECRET, c.env.DB);
    const payload = await verifyMediaToken<SignedPutPayload>(token, secret);
    if (payload?.kind !== "put") {
      throw new AppError("UNAUTHORIZED", 401, "auth.required");
    }
    if (!Number.isFinite(payload.maxBytes) || payload.maxBytes <= 0) {
      await c.req.raw.body?.cancel().catch(() => {});
      throw new AppError("UNAUTHORIZED", 401, "auth.required");
    }

    const rawLen = c.req.header("content-length");
    if (rawLen !== undefined && rawLen.trim() !== "") {
      const trimmedLen = rawLen.trim();
      const lenHeader = /^\d+$/.test(trimmedLen) ? Number(trimmedLen) : Number.NaN;
      if (!Number.isFinite(lenHeader) || lenHeader <= 0) {
        await c.req.raw.body?.cancel().catch(() => {});
        throw new AppError("VALIDATION_ERROR", 400, "media.fileSizeRange");
      }
      if (lenHeader > payload.maxBytes) {
        await c.req.raw.body?.cancel().catch(() => {});
        throw new AppError("VALIDATION_ERROR", 413, "media.fileSizeRange");
      }
    }

    const body = c.req.raw.body;
    if (!body) {
      throw new AppError(
        "VALIDATION_ERROR",
        400,
        payload.isSvg ? "media.fileSizeRange" : "media.fileFieldRequired",
      );
    }

    const expectedMime = payload.isSvg ? undefined : normalizeExpectedMime(payload.contentType);
    const receivedBytes = await readSignedPutBody(body, payload.maxBytes, expectedMime);

    const s3Cfg = resolveR2Bucket(c.env)
      ? null
      : await readSetting<StoredStorageConfig>(
          c.get("db"),
          SETTING_KEYS.STORAGE_S3,
          DEFAULT_STORAGE_S3,
        );

    if (payload.isSvg) {
      const sanitizedSvg = sanitizeSvg(Buffer.from(receivedBytes).toString("utf8")).trim();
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

    await putStorageObjectStream(c.env, s3Cfg, payload.key, receivedBytes, payload.contentType);
    return c.json({ ok: true, key: payload.key });
  });
}
