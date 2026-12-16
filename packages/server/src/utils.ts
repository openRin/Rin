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

export function escapeXml(value: string): string {
  return stripInvalidXmlChars(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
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
  const id = Number.parseInt(c.req.param(paramName), 10);
  if (!Number.isFinite(id) || (opts?.min !== undefined && id < opts.min)) {
    throw new AppError("BAD_REQUEST", 400, errorKey);
  }
  return id;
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
