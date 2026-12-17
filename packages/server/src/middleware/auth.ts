import type { Permission, Role, UserDTO, UserStatus } from "@openrin/contracts";
import { hasPermission } from "@openrin/core";
import { getOrCreateSigningSecret, sha256Hex, verifyAccessToken } from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import {
  type CachedAuthHit,
  getIsolateCache,
  invalidateIsolateCache,
  setBoundedMapEntry,
} from "../isolate-cache.ts";
import { getCookie, type MiddlewareHandler } from "../router.ts";
import { toUserDto } from "../utils.ts";
import { peekInternalContext } from "./internal-context.ts";

export const SESSION_COOKIE_NAME = "rin_session";
const PAT_LAST_USED_THROTTLE_MS = 60_000;
const AUTH_CACHE_TTL_MS = 15_000;
const MAX_AUTH_CACHE_ENTRIES = 128;
const MAX_PAT_LAST_USED_ENTRIES = 256;

export function invalidateAuthCache(d1?: D1Database): void {
  if (d1) {
    const bucket = getIsolateCache(d1);
    bucket.authHits.clear();
    bucket.patLastUsed.clear();
    return;
  }
  invalidateIsolateCache();
}

function getCachedAuth(
  d1: D1Database,
  key: string,
  nowMs: number,
  nowIso: string,
): CachedAuthHit | null {
  const map = getIsolateCache(d1).authHits;
  const hit = map.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= nowMs || (hit.validUntilIso && hit.validUntilIso <= nowIso)) {
    map.delete(key);
    return null;
  }
  return hit;
}

function setCachedAuth(d1: D1Database, key: string, entry: CachedAuthHit): void {
  setBoundedMapEntry(getIsolateCache(d1).authHits, key, entry, MAX_AUTH_CACHE_ENTRIES);
}

function shouldUpdatePatLastUsed(d1: D1Database, tokenId: number, nowMs: number): boolean {
  const map = getIsolateCache(d1).patLastUsed;
  const prev = map.get(tokenId) ?? 0;
  if (nowMs - prev < PAT_LAST_USED_THROTTLE_MS) {
    return false;
  }
  setBoundedMapEntry(map, tokenId, nowMs, MAX_PAT_LAST_USED_ENTRIES);
  return true;
}

function isMissingAuthTable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table/i.test(msg);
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
  expires_at: string;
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
        let hit: PatHitRow | null = null;
        try {
          hit = await db
            .prepare(
              "SELECT t.id AS token_id, t.expires_at, u.id, u.username, u.display_name, u.email, u.avatar_url, u.role, u.status, u.created_at " +
                "FROM api_tokens t INNER JOIN users u ON t.user_id = u.id WHERE t.token_hash = ? LIMIT 1",
            )
            .bind(tokenHash)
            .first<PatHitRow>();
        } catch (err) {
          if (!isMissingAuthTable(err)) throw err;
        }

        if (hit && hit.status === "active" && (!hit.expires_at || hit.expires_at > nowIso)) {
          matchedUser = toUserDto(hit);
          matchedTokenId = hit.token_id;
          setCachedAuth(c.env.DB, cacheKey, {
            user: matchedUser,
            sessionId: null,
            tokenId: hit.token_id,
            validUntilIso: hit.expires_at,
            expiresAt: nowMs + AUTH_CACHE_TTL_MS,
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

    if (token.split(".").length === 3) {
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
          let hit: SessionHitRow | null = null;
          try {
            hit = await db
              .prepare(
                "SELECT s.id AS session_id, s.expires_at, u.id, u.username, u.display_name, u.email, u.avatar_url, u.role, u.status, u.created_at " +
                  "FROM sessions s INNER JOIN users u ON s.user_id = u.id " +
                  "WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1",
              )
              .bind(payload.sid, payload.sub, nowIso)
              .first<SessionHitRow>();
          } catch (err) {
            if (!isMissingAuthTable(err)) throw err;
          }

          if (hit && hit.status === "active") {
            const userDto = toUserDto(hit);
            const jwtExpIso = new Date(payload.exp * 1000).toISOString();
            const validUntilIso = hit.expires_at < jwtExpIso ? hit.expires_at : jwtExpIso;
            c.set("user", userDto);
            c.set("authMode", "bearer");
            c.set("sessionId", hit.session_id);
            setCachedAuth(c.env.DB, cacheKey, {
              user: userDto,
              sessionId: hit.session_id,
              validUntilIso,
              expiresAt: nowMs + AUTH_CACHE_TTL_MS,
            });
            authDesc = "bearer";
          }
        }
      }
    }
    endTiming?.(authDesc);
    return next();
  }

  if (c.req.method === "GET" || c.req.method === "HEAD") {
    const host = c.get("pluginHost");
    if (host?.isPublicReadPath(c.req.path)) {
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
      let hit: SessionHitRow | null = null;
      try {
        hit = await db
          .prepare(
            "SELECT s.id AS session_id, s.expires_at, u.id, u.username, u.display_name, u.email, u.avatar_url, u.role, u.status, u.created_at " +
              "FROM sessions s INNER JOIN users u ON s.user_id = u.id " +
              "WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? LIMIT 1",
          )
          .bind(tokenHash, nowIso)
          .first<SessionHitRow>();
      } catch (err) {
        if (!isMissingAuthTable(err)) throw err;
      }

      if (hit && hit.status === "active") {
        const userDto = toUserDto(hit);
        c.set("user", userDto);
        c.set("authMode", "cookie");
        c.set("sessionId", hit.session_id);
        setCachedAuth(c.env.DB, cacheKey, {
          user: userDto,
          sessionId: hit.session_id,
          validUntilIso: hit.expires_at,
          expiresAt: nowMs + AUTH_CACHE_TTL_MS,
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
