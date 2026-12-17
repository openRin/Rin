import { Buffer } from "node:buffer";
import { scrypt, timingSafeEqual } from "node:crypto";
import { SETTING_KEYS } from "@openrin/core";
import { getIsolateCache } from "./isolate-cache.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64url");
}

function fromBase64Url(input: string): Uint8Array {
  return new Uint8Array(Buffer.from(input, "base64url"));
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export function generateOpaqueToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(value));
  return Buffer.from(digest).toString("hex");
}

const SCRYPT_N = 1024;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;
const MAX_PBKDF2_ITERATIONS = 100_000;

function deriveScrypt(
  password: string,
  salt: Uint8Array,
  N: number,
  r: number,
  p: number,
  keylen: number,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, { N, r, p }, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(new Uint8Array(derivedKey.buffer, derivedKey.byteOffset, derivedKey.byteLength));
    });
  });
}

export function needsPasswordRehash(storedHash: string): boolean {
  return !storedHash.startsWith(`scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$`);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const hashBytes = await deriveScrypt(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_KEYLEN);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${toBase64Url(salt)}$${toBase64Url(hashBytes)}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts[0] === "scrypt" && parts.length === 6) {
    const N = Number.parseInt(parts[1]!, 10);
    const r = Number.parseInt(parts[2]!, 10);
    const p = Number.parseInt(parts[3]!, 10);
    const isPow2 = Number.isInteger(N) && N >= 1024 && N <= 32_768 && (N & (N - 1)) === 0;
    if (
      !isPow2 ||
      !Number.isInteger(r) ||
      r < 1 ||
      r > 16 ||
      !Number.isInteger(p) ||
      p < 1 ||
      p > 4
    ) {
      return false;
    }
    try {
      const salt = fromBase64Url(parts[4]!);
      const expected = fromBase64Url(parts[5]!);
      if (salt.byteLength === 0 || expected.byteLength === 0) {
        return false;
      }
      const derived = await deriveScrypt(password, salt, N, r, p, expected.byteLength);
      return constantTimeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  if (parts.length !== 4 || parts[0] !== "pbkdf2") {
    return false;
  }
  const iterations = Number.parseInt(parts[1]!, 10);
  if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > MAX_PBKDF2_ITERATIONS) {
    return false;
  }

  try {
    const salt = fromBase64Url(parts[2]!);
    const expected = fromBase64Url(parts[3]!);

    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      textEncoder.encode(password),
      "PBKDF2",
      false,
      ["deriveBits"],
    );

    const bits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) as ArrayBuffer,
        iterations,
        hash: "SHA-256",
      },
      keyMaterial,
      expected.length * 8,
    );

    return constantTimeEqual(new Uint8Array(bits), expected);
  } catch {
    return false;
  }
}

export interface AccessTokenPayload {
  sub: number;
  sid: string;
  exp: number;
}

let lastHmacSecret: string | null = null;
let lastHmacKey: CryptoKey | null = null;

async function importHmacKey(secret: string): Promise<CryptoKey> {
  if (lastHmacSecret === secret && lastHmacKey) {
    return lastHmacKey;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  lastHmacSecret = secret;
  lastHmacKey = key;
  return key;
}

export async function signAccessToken(
  payload: Omit<AccessTokenPayload, "exp">,
  secret: string,
  ttlSeconds = 900,
): Promise<string> {
  const headerB64 = toBase64Url(textEncoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const fullPayload: AccessTokenPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const payloadB64 = toBase64Url(textEncoder.encode(JSON.stringify(fullPayload)));
  const signingInput = `${headerB64}.${payloadB64}`;

  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, textEncoder.encode(signingInput));
  return `${signingInput}.${toBase64Url(new Uint8Array(sig))}`;
}

export async function verifyAccessToken(
  token: string,
  secret: string,
): Promise<AccessTokenPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const signingInput = `${headerB64}.${payloadB64}`;

  try {
    const key = await importHmacKey(secret);
    const sigBytes = fromBase64Url(sigB64);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes.buffer as ArrayBuffer,
      textEncoder.encode(signingInput),
    );
    if (!valid) {
      return null;
    }

    const decoded = JSON.parse(textDecoder.decode(fromBase64Url(payloadB64))) as AccessTokenPayload;
    if (!decoded.sub || !decoded.sid || !decoded.exp) {
      return null;
    }
    if (decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export async function getOrCreateSigningSecret(
  db: D1Database,
  envSecret?: string,
  cacheKey?: D1Database,
): Promise<string> {
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }

  const bucket = cacheKey ? getIsolateCache(cacheKey) : null;
  if (bucket?.signingSecret) {
    return bucket.signingSecret;
  }

  try {
    const row = await db
      .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
      .bind(SETTING_KEYS.AUTH_SIGNING_SECRET)
      .first<{ value_json?: string }>();

    if (row?.value_json) {
      const parsed = JSON.parse(row.value_json) as string;
      if (typeof parsed === "string" && parsed.length >= 16) {
        if (bucket) {
          bucket.signingSecret = parsed;
        }
        return parsed;
      }
    }

    const generated = generateOpaqueToken(32);
    const upserted = await db
      .prepare(
        "INSERT INTO site_settings (key, value_json, is_public) VALUES (?, ?, 0) " +
          "ON CONFLICT(key) DO UPDATE SET value_json = site_settings.value_json RETURNING value_json",
      )
      .bind(SETTING_KEYS.AUTH_SIGNING_SECRET, JSON.stringify(generated))
      .first<{ value_json?: string }>();
    const persisted = upserted?.value_json
      ? (JSON.parse(upserted.value_json) as string)
      : generated;
    const secret = typeof persisted === "string" && persisted.length >= 16 ? persisted : generated;
    if (bucket) {
      bucket.signingSecret = secret;
    }
    return secret;
  } catch {
    return generateOpaqueToken(32);
  }
}
