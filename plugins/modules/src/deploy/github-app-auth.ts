import { Buffer } from "node:buffer";

const GITHUB_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const BUILTIN_SPEC_RE = /^builtin:([a-z0-9][a-z0-9-]{1,48})$/i;
const RSA_ALG_ID = new Uint8Array([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);
const PKCS8_VERSION = new Uint8Array([0x02, 0x01, 0x00]);

function encodeDerLength(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  if (len < 0x100) return new Uint8Array([0x81, len]);
  if (len < 0x10000) return new Uint8Array([0x82, (len >> 8) & 0xff, len & 0xff]);
  return new Uint8Array([0x83, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function wrapPkcs1ToPkcs8(pkcs1Der: Uint8Array): Uint8Array {
  const octet = concatBytes(new Uint8Array([0x04]), encodeDerLength(pkcs1Der.length), pkcs1Der);
  const inner = concatBytes(PKCS8_VERSION, RSA_ALG_ID, octet);
  return concatBytes(new Uint8Array([0x30]), encodeDerLength(inner.length), inner);
}

function decodePem(pem: string): { isPkcs1: boolean; der: Uint8Array } {
  const isPkcs1 = pem.includes("BEGIN RSA PRIVATE KEY");
  const base64 = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  return { isPkcs1, der: new Uint8Array(Buffer.from(base64, "base64")) };
}

function base64UrlEncode(input: Uint8Array | string): string {
  const buf =
    typeof input === "string"
      ? Buffer.from(input, "utf8")
      : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return buf.toString("base64url");
}

export async function signGitHubAppJwt(appId: number, privateKeyPem: string): Promise<string> {
  const { isPkcs1, der } = decodePem(privateKeyPem);
  const pkcs8 = isPkcs1 ? wrapPkcs1ToPkcs8(der) : der;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8 as BufferSource,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(appId) }),
  );
  const signingInput = `${header}.${payload}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput)),
  );
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function buildGitHubAppManifest(opts: {
  origin: string;
  siteName: string;
  appName?: string;
}): Record<string, unknown> {
  const rawName = (opts.appName?.trim() || `Rin Plugins (${opts.siteName || "Blog"})`)
    .replace(/[^a-zA-Z0-9 _-]/g, "")
    .trim();
  const name = (rawName || "Rin Plugins").slice(0, 34);
  const origin = opts.origin.replace(/\/+$/, "");

  return {
    name,
    url: origin,
    redirect_url: `${origin}/api/v1/admin/plugins/github-app/callback`,
    setup_url: `${origin}/api/v1/admin/plugins/github-app/install-callback`,
    setup_on_update: true,
    public: false,
    hook_attributes: {
      url: `${origin}/api/v1/health`,
      active: false,
    },
    default_permissions: {
      actions: "write",
      actions_variables: "write",
      contents: "read",
      metadata: "read",
    },
    default_events: [],
  };
}

export function normalizePluginRepoSpec(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  const builtinMatch = trimmed.match(BUILTIN_SPEC_RE);
  if (builtinMatch?.[1]) {
    return `builtin:${builtinMatch[1].toLowerCase()}`;
  }

  let normalized = trimmed;
  let ref = "";

  if (normalized.startsWith("https://github.com/")) {
    normalized = normalized.slice("https://github.com/".length);
  } else if (normalized.startsWith("http://github.com/")) {
    normalized = normalized.slice("http://github.com/".length);
  } else if (normalized.includes("://")) {
    return null;
  }

  const hashIdx = normalized.indexOf("#");
  if (hashIdx !== -1) {
    ref = normalized.slice(hashIdx + 1).trim();
    normalized = normalized.slice(0, hashIdx);
  } else {
    const atIdx = normalized.indexOf("@");
    if (atIdx !== -1) {
      ref = normalized.slice(atIdx + 1).trim();
      normalized = normalized.slice(0, atIdx);
    }
  }

  const parts = normalized.split("/").filter(Boolean);
  if (parts.length < 2) return null;

  const owner = parts[0]!;
  const rawRepo = parts[1]!.endsWith(".git") ? parts[1]!.slice(0, -4) : parts[1]!;
  if (!GITHUB_SEGMENT_RE.test(owner) || !GITHUB_SEGMENT_RE.test(rawRepo)) return null;
  if (owner === "." || owner === ".." || rawRepo === "." || rawRepo === "..") return null;

  let subpath = "";
  if (parts.length >= 4 && (parts[2] === "tree" || parts[2] === "commit")) {
    if (!ref) ref = parts[3] ?? "";
    subpath = parts.slice(4).join("/");
  } else if (parts.length > 2) {
    subpath = parts.slice(2).join("/");
  }

  if (subpath.split("/").some((seg) => seg === "." || seg === "..")) return null;
  const base = subpath ? `${owner}/${rawRepo}/${subpath}` : `${owner}/${rawRepo}`;
  return ref ? `${base}#${ref}` : base;
}
