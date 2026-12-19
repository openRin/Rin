import { Buffer } from "node:buffer";
import { scrypt, timingSafeEqual } from "node:crypto";

const SCRYPT_N = 1024;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;
const SALT_BYTES = 16;
const HEX_RE = /^[0-9a-f]+$/i;

function deriveKey(password: string, salt: Uint8Array, keylen: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }, (err, derived) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(new Uint8Array(derived.buffer, derived.byteOffset, derived.byteLength));
    });
  });
}

export async function hashEntryPassword(password: string): Promise<string> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const derived = await deriveKey(password, salt, SCRYPT_KEYLEN);
  const saltHex = Buffer.from(salt).toString("hex");
  const hashHex = Buffer.from(derived).toString("hex");
  return `${saltHex}:${hashHex}`;
}

export async function verifyEntryPassword(password: string, storedHash: string): Promise<boolean> {
  if (!password || !storedHash) return false;
  const colonIdx = storedHash.indexOf(":");
  if (colonIdx <= 0 || colonIdx !== storedHash.lastIndexOf(":")) return false;

  const saltHex = storedHash.slice(0, colonIdx);
  const hashHex = storedHash.slice(colonIdx + 1);
  if (
    saltHex.length !== SALT_BYTES * 2 ||
    hashHex.length !== SCRYPT_KEYLEN * 2 ||
    !HEX_RE.test(saltHex) ||
    !HEX_RE.test(hashHex)
  ) {
    return false;
  }

  try {
    const salt = new Uint8Array(Buffer.from(saltHex, "hex"));
    const expected = new Uint8Array(Buffer.from(hashHex, "hex"));
    const derived = await deriveKey(password, salt, expected.byteLength);
    if (derived.byteLength !== expected.byteLength) return false;
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}
