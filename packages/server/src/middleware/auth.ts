import type { Permission, UserDTO } from "@rin/contracts";
import { hasPermission } from "@rin/core";
import { apiTokens, sessions, users } from "@rin/db";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { getOrCreateSigningSecret, sha256Hex, verifyAccessToken } from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";

export const SESSION_COOKIE_NAME = "rin_session";

function toUserDto(row: typeof users.$inferSelect): UserDTO {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    email: row.email,
    avatarUrl: row.avatarUrl,
    role: row.role,
    status: row.status,
    createdAt: row.createdAt,
  };
}

export const resolveAuthMiddleware: MiddlewareHandler<ServerEnv> = async (c, next) => {
  const endTiming = c.get("timing")?.start("auth");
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
      const rows = await db
        .select({ token: apiTokens, user: users })
        .from(apiTokens)
        .innerJoin(users, eq(apiTokens.userId, users.id))
        .where(eq(apiTokens.tokenHash, tokenHash))
        .limit(1);

      const hit = rows[0];
      if (
        hit &&
        hit.user.status === "active" &&
        (!hit.token.expiresAt || hit.token.expiresAt > nowIso)
      ) {
        c.set("user", toUserDto(hit.user));
        c.set("authMode", "pat");
        authDesc = "pat";
        await db
          .update(apiTokens)
          .set({ lastUsedAt: nowIso })
          .where(eq(apiTokens.id, hit.token.id))
          .catch(() => {});
      }
      endTiming?.(authDesc);
      return next();
    }

    const secret = await getOrCreateSigningSecret(db, c.env.JWT_SECRET, c.env.DB);
    const payload = await verifyAccessToken(token, secret);
    if (payload) {
      const rows = await db
        .select({ session: sessions, user: users })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(
          and(
            eq(sessions.id, payload.sid),
            eq(sessions.userId, payload.sub),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, nowIso),
          ),
        )
        .limit(1);

      const hit = rows[0];
      if (hit && hit.user.status === "active") {
        c.set("user", toUserDto(hit.user));
        c.set("authMode", "bearer");
        c.set("sessionId", hit.session.id);
        authDesc = "bearer";
      }
    }
    endTiming?.(authDesc);
    return next();
  }

  const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
  if (cookieToken) {
    const tokenHash = await sha256Hex(cookieToken);
    const rows = await db
      .select({ session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(
        and(
          eq(sessions.tokenHash, tokenHash),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, nowIso),
        ),
      )
      .limit(1);

    const hit = rows[0];
    if (hit && hit.user.status === "active") {
      c.set("user", toUserDto(hit.user));
      c.set("authMode", "cookie");
      c.set("sessionId", hit.session.id);
      authDesc = "cookie";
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
