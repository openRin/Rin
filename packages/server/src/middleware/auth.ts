import type { Permission, Role, UserDTO, UserStatus } from "@openrin/contracts";
import { hasPermission } from "@openrin/core";
import { getOrCreateSigningSecret, sha256Hex, verifyAccessToken } from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { getCookie, type MiddlewareHandler } from "../router.ts";
import { toUserDto } from "../utils.ts";
import { peekInternalContext } from "./internal-context.ts";

export const SESSION_COOKIE_NAME = "rin_session";
const PAT_LAST_USED_THROTTLE_MS = 60_000;
const AUTH_CACHE_TTL_MS = 15_000;
const MAX_AUTH_CACHE_ENTRIES = 128;

interface CachedAuthHit {
  user: UserDTO;
  sessionId: string | null;
  tokenId?: number;
  validUntilIso?: string | null;
  expiresAtMs: number;
}

const patLastUsedByDb = new WeakMap<D1Database, Map<number, number>>();
let authCacheByDb = new WeakMap<D1Database, Map<string, CachedAuthHit>>();

export function invalidateAuthCache(d1?: D1Database): void {
  if (d1) {
    authCacheByDb.delete(d1);
    return;
  }
  authCacheByDb = new WeakMap();
}

function getCachedAuth(
  d1: D1Database,
  key: string,
  nowMs: number,
  nowIso: string,
): CachedAuthHit | null {
  const map = authCacheByDb.get(d1);
  if (!map) return null;
  const hit = map.get(key);
  if (!hit) return null;
  if (hit.expiresAtMs <= nowMs || (hit.validUntilIso && hit.validUntilIso <= nowIso)) {
    map.delete(key);
    return null;
  }
  return hit;
}

function setCachedAuth(d1: D1Database, key: string, entry: CachedAuthHit): void {
  let map = authCacheByDb.get(d1);
  if (!map) {
    map = new Map();
    authCacheByDb.set(d1, map);
  }
  if (map.size >= MAX_AUTH_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, entry);
}

function shouldUpdatePatLastUsed(d1: D1Database, tokenId: number, nowMs: number): boolean {
  let map = patLastUsedByDb.get(d1);
  if (!map) {
    map = new Map();
    patLastUsedByDb.set(d1, map);
  }
  const prev = map.get(tokenId) ?? 0;
  if (nowMs - prev < PAT_LAST_USED_THROTTLE_MS) {
    return false;
  }
  map.set(tokenId, nowMs);
  return true;
}

function isPublicReadOnlyPath(method: string, pathname: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  return (
    pathname === "/api/v1/health" ||
    pathname === "/v1/health" ||
    pathname === "/api/v1/site" ||
    pathname === "/v1/site" ||
    pathname === "/api/v1/entries" ||
    pathname === "/v1/entries" ||
    pathname.startsWith("/api/v1/entries/") ||
    pathname.startsWith("/v1/entries/") ||
    pathname === "/api/v1/tags" ||
    pathname === "/v1/tags" ||
    pathname === "/api/v1/search" ||
    pathname === "/v1/search" ||
    pathname === "/api/v1/friends" ||
    pathname === "/v1/friends" ||
    pathname === "/api/v1/moments" ||
    pathname === "/v1/moments" ||
    pathname === "/api/v1/comments" ||
    pathname === "/v1/comments"
  );
}

interface AuthUserRow {
  id: number;
  username: string;
  display_name: string;
  email: string | null;
  avatar_url: string | null;
  role: Role;
  status: UserStatus;
  created_at: string;
}

interface PatHitRow extends AuthUserRow {
  token_id: number;
  expires_at: string | null;
}

interface SessionHitRow extends AuthUserRow {
  session_id: string;
}

export const resolveAuthMiddleware: MiddlewareHandler<ServerEnv> = async (c, next) => {
  const endTiming = c.get("timing")?.start("auth");
  const inherited = peekInternalContext(c.req.raw);
  if (inherited) {
    c.set("user", inherited.user);
    c.set("authMode", inherited.authMode);
    c.set("sessionId", inherited.sessionId);
    endTiming?.(inherited.authMode ? `${inherited.authMode}-inherited` : "anon-inherited");
    return next();
  }

  c.set("user", null);
  c.set("authMode", null);
  c.set("sessionId", null);

  const db = c.get("db");
  const nowIso = new Date().toISOString();
  const authHeader = c.req.header("Authorization");
  let authDesc = "anon";

  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();

    if (token.startsWith("rin_pat_")) {
      const tokenHash = await sha256Hex(token);
      const nowMs = Date.now();
      const cacheKey = `pat:${tokenHash}`;
      const cached = getCachedAuth(c.env.DB, cacheKey, nowMs, nowIso);
      let matchedUser: UserDTO | null = cached?.user ?? null;
      let matchedTokenId: number | undefined = cached?.tokenId;
      if (cached) {
        authDesc = "pat-cache";
      } else {
        const hit = await db
          .prepare(
            "SELECT t.id AS token_id, t.expires_at, u.id, u.username, u.display_name, u.email, u.avatar_url, u.role, u.status, u.created_at " +
              "FROM api_tokens t INNER JOIN users u ON t.user_id = u.id WHERE t.token_hash = ? LIMIT 1",
          )
          .bind(tokenHash)
          .first<PatHitRow>();

        if (hit && hit.status === "active" && (!hit.expires_at || hit.expires_at > nowIso)) {
          matchedUser = toUserDto(hit);
          matchedTokenId = hit.token_id;
          setCachedAuth(c.env.DB, cacheKey, {
            user: matchedUser,
            sessionId: null,
            tokenId: hit.token_id,
            validUntilIso: hit.expires_at,
            expiresAtMs: nowMs + AUTH_CACHE_TTL_MS,
          });
          authDesc = "pat";
        }
      }

      if (matchedUser && matchedTokenId !== undefined) {
        c.set("user", matchedUser);
        c.set("authMode", "pat");
        if (shouldUpdatePatLastUsed(c.env.DB, matchedTokenId, nowMs)) {
          const touchPromise = c.env.DB.prepare(
            "UPDATE api_tokens SET last_used_at = ? WHERE id = ?",
          )
            .bind(nowIso, matchedTokenId)
            .run()
            .catch(() => {});
          if (c.executionCtx && typeof c.executionCtx.waitUntil === "function") {
            c.executionCtx.waitUntil(touchPromise);
          } else {
            await touchPromise;
          }
        }
      }
      endTiming?.(authDesc);
      return next();
    }

    const secret = await getOrCreateSigningSecret(db, c.env.JWT_SECRET, c.env.DB);
    const payload = await verifyAccessToken(token, secret);
    if (payload) {
      const nowMs = Date.now();
      const cacheKey = `jwt:${payload.sid}:${payload.sub}`;
      const cached = getCachedAuth(c.env.DB, cacheKey, nowMs, nowIso);
      if (cached) {
        c.set("user", cached.user);
        c.set("authMode", "bearer");
        c.set("sessionId", cached.sessionId);
        authDesc = "bearer-cache";
      } else {
        const hit = await db
          .prepare(
            "SELECT s.id AS session_id, u.id, u.username, u.display_name, u.email, u.avatar_url, u.role, u.status, u.created_at " +
              "FROM sessions s INNER JOIN users u ON s.user_id = u.id " +
              "WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1",
          )
          .bind(payload.sid, payload.sub, nowIso)
          .first<SessionHitRow>();

        if (hit && hit.status === "active") {
          const userDto = toUserDto(hit);
          c.set("user", userDto);
          c.set("authMode", "bearer");
          c.set("sessionId", hit.session_id);
          setCachedAuth(c.env.DB, cacheKey, {
            user: userDto,
            sessionId: hit.session_id,
            expiresAtMs: nowMs + AUTH_CACHE_TTL_MS,
          });
          authDesc = "bearer";
        }
      }
    }
    endTiming?.(authDesc);
    return next();
  }

  if (c.req.method === "GET" || c.req.method === "HEAD") {
    const host = c.get("pluginHost");
    const isPublic = host?.aotDispatch?.isPublicReadPath
      ? host.isPublicReadPath(c.req.path)
      : isPublicReadOnlyPath(c.req.method, c.req.path);
    if (isPublic) {
      endTiming?.("public-skip");
      return next();
    }
  }

  const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
  if (cookieToken) {
    const tokenHash = await sha256Hex(cookieToken);
    const nowMs = Date.now();
    const cacheKey = `cookie:${tokenHash}`;
    const cached = getCachedAuth(c.env.DB, cacheKey, nowMs, nowIso);
    if (cached) {
      c.set("user", cached.user);
      c.set("authMode", "cookie");
      c.set("sessionId", cached.sessionId);
      authDesc = "cookie-cache";
    } else {
      const hit = await db
        .prepare(
          "SELECT s.id AS session_id, u.id, u.username, u.display_name, u.email, u.avatar_url, u.role, u.status, u.created_at " +
            "FROM sessions s INNER JOIN users u ON s.user_id = u.id " +
            "WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1",
        )
        .bind(tokenHash, nowIso)
        .first<SessionHitRow>();

      if (hit && hit.status === "active") {
        const userDto = toUserDto(hit);
        c.set("user", userDto);
        c.set("authMode", "cookie");
        c.set("sessionId", hit.session_id);
        setCachedAuth(c.env.DB, cacheKey, {
          user: userDto,
          sessionId: hit.session_id,
          expiresAtMs: nowMs + AUTH_CACHE_TTL_MS,
        });
        authDesc = "cookie";
      }
    }
  }

  endTiming?.(authDesc);
  return next();
};

export const requireAuth: MiddlewareHandler<ServerEnv> = async (c, next) => {
  if (!c.get("user")) {
    throw new AppError("UNAUTHORIZED", 401, "auth.required");
  }
  return next();
};

export function requirePermission(permission: Permission): MiddlewareHandler<ServerEnv> {
  return async (c, next) => {
    const user = c.get("user");
    if (!user) {
      throw new AppError("UNAUTHORIZED", 401, "auth.required");
    }
    if (!hasPermission(user.role, permission)) {
      throw new AppError("FORBIDDEN", 403, "auth.missingPermission", {
        params: { permission },
      });
    }
    return next();
  };
}
