import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import type { MediaVariantPreset } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import { readSetting, SETTING_KEYS } from "@openrin/core";
import { sanitizeRenderedHtml } from "@openrin/markdown/edge";
import type { ServerEnv } from "@openrin/server";
import { resolveR2Bucket } from "@openrin/server/bindings";
import { getOrCreateSigningSecret } from "@openrin/server/crypto";
import { AppError } from "@openrin/server/errors";
import { DEFAULT_STORAGE_S3, type StoredStorageConfig } from "@openrin/server/settings-store";
import { putStorageObjectStream } from "@openrin/server/storage";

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

export function registerMediaSignedPutRoute(app: Router<ServerEnv>): void {
  app.put("/signed-put/:token", async (c) => {
    const token = c.req.param("token");
    const secret = await getOrCreateSigningSecret(c.get("db"), c.env.JWT_SECRET, c.env.DB);
    const payload = await verifyMediaToken<SignedPutPayload>(token, secret);
    if (payload?.kind !== "put") {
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
