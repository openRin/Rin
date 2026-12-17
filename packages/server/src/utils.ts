import type { Role, UserDTO, UserStatus } from "@openrin/contracts";
import type { ServerErrorKey } from "@openrin/i18n/errors";
import { AppError } from "./errors.ts";
import type { EnvSpec, RouterContext } from "./router.ts";

export interface UserRowLike {
  id: number;
  username: string;
  display_name: string;
  email: string | null;
  avatar_url: string | null;
  role: string;
  status: string;
  created_at: string;
}

export function toUserDto(row: UserRowLike): UserDTO {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    email: row.email,
    avatarUrl: row.avatar_url,
    role: row.role as Role,
    status: row.status as UserStatus,
    createdAt: row.created_at,
  };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: XML 1.0 forbids these control characters
const INVALID_XML_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

export function stripInvalidXmlChars(value: string): string {
  return value.replace(INVALID_XML_CHAR_RE, "");
}

const XML_ESCAPE_MAP: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

export function escapeXml(value: string): string {
  return stripInvalidXmlChars(value).replace(/[&<>"']/g, (ch) => XML_ESCAPE_MAP[ch] ?? ch);
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function slugify(
  raw: string,
  fallback = "item",
  options?: { timestampFallback?: boolean },
): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (clean) return clean;
  return options?.timestampFallback ? `${fallback}-${Date.now()}` : fallback;
}

export function parseIdParam(
  c: RouterContext<EnvSpec>,
  paramName: string,
  errorKey: ServerErrorKey,
  opts?: { min?: number },
): number {
  const raw = c.req.param(paramName).trim();
  if (!/^-?\d+$/.test(raw)) {
    throw new AppError("BAD_REQUEST", 400, errorKey);
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || (opts?.min !== undefined && id < opts.min)) {
    throw new AppError("BAD_REQUEST", 400, errorKey);
  }
  return id;
}

export function isBlockedRemoteHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "::" ||
    host.startsWith("fe80:") ||
    (host.includes(":") && (host.startsWith("fc") || host.startsWith("fd"))) ||
    host.startsWith("::ffff:")
  ) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

export async function safeFetchRemoteBytes(
  rawUrl: string,
  opts: {
    maxBytes?: number;
    timeoutMs?: number;
    accept?: string;
    headers?: Record<string, string>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const fetchFn = opts.fetchImpl ?? fetch;
  let currentUrl = rawUrl;

  for (let redirects = 0; redirects < 4; redirects++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Disallowed protocol: ${parsed.protocol}`);
    }
    if (isBlockedRemoteHost(parsed.hostname)) {
      throw new Error(`Blocked remote host: ${parsed.hostname}`);
    }
    const headers: Record<string, string> = {
      ...(opts.headers ?? {}),
      ...(opts.accept ? { Accept: opts.accept } : {}),
    };
    const res = await fetchFn(parsed.toString(), {
      method: "GET",
      redirect: "manual",
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!location) {
        throw new Error(`Redirect (${res.status}) missing location header`);
      }
      currentUrl = new URL(location, parsed).toString();
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Remote fetch failed (${res.status})`);
    }
    const lenHeader = res.headers.get("content-length");
    if (lenHeader && Number(lenHeader) > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`Remote payload exceeds ${maxBytes} bytes`);
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw new Error(`Remote payload exceeds ${maxBytes} bytes`);
    }
    return {
      bytes: new Uint8Array(buf),
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
    };
  }
  throw new Error("Too many redirects");
}

export function parsePagination(
  c: RouterContext<EnvSpec>,
  opts?: { defaultLimit?: number; maxLimit?: number; defaultOffset?: number },
): { limit: number; offset: number } {
  const defaultLimit = opts?.defaultLimit ?? 20;
  const maxLimit = opts?.maxLimit ?? 50;
  const defaultOffset = opts?.defaultOffset ?? 0;

  const rawLimit = Number.parseInt(c.req.query("limit") ?? "", 10);
  const rawOffset = Number.parseInt(c.req.query("offset") ?? "", 10);

  const limit = Math.min(
    maxLimit,
    Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : defaultLimit),
  );
  const offset = Math.max(0, Number.isFinite(rawOffset) ? rawOffset : defaultOffset);
  return { limit, offset };
}

export function parseOptionalPagination(
  c: RouterContext<EnvSpec>,
  opts?: { defaultLimit?: number; maxLimit?: number; defaultOffset?: number },
): { limit: number; offset: number } | null {
  const rawLimit = c.req.query("limit");
  const rawOffset = c.req.query("offset");
  if (
    (rawLimit === undefined || rawLimit === "") &&
    (rawOffset === undefined || rawOffset === "")
  ) {
    return null;
  }
  return parsePagination(c, opts);
}
