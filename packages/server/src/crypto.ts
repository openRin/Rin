import { SETTING_KEYS } from "@openrin/core";
import { getIsolateCache } from "./isolate-cache.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export function generateOpaqueToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(value));
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

const PBKDF2_ITERATIONS = 100_000;
const MAX_PBKDF2_ITERATIONS = 600_000;

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);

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
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    keyMaterial,
    256,
  );

  const hashBytes = new Uint8Array(bits);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(hashBytes)}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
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
