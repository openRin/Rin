import { vValidator } from "@hono/valibot-validator";
import {
  type AuthMeResponse,
  type AuthTokenResponse,
  LoginSchema,
  RefreshTokenSchema,
  UpdateProfileSchema,
  type UserDTO,
} from "@rin/contracts";
import { bumpCacheEpoch } from "@rin/core";
import { sessions, users } from "@rin/db";
import { and, eq, gt, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import {
  generateOpaqueToken,
  getOrCreateSigningSecret,
  hashPassword,
  sha256Hex,
  signAccessToken,
  verifyPassword,
} from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, errorPayload } from "../errors.ts";
import { requireAuth, SESSION_COOKIE_NAME } from "../middleware/auth.ts";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;
const ACCESS_TOKEN_TTL_SECONDS = 60 * 15;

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

export function createAuthRoutes() {
  const app = new Hono<ServerEnv>();

  app.post(
    "/login",
    vValidator("json", LoginSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid login payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid("json");

      const found = await db
        .select()
        .from(users)
        .where(eq(users.username, input.username))
        .limit(1);

      const userRow = found[0];
      if (!userRow?.passwordHash || userRow.status !== "active") {
        throw new AppError("UNAUTHORIZED", 401, "Invalid username or password");
      }

      const timing = c.get("timing");
      const valid = await timing.time("pbkdf2", () =>
        verifyPassword(input.password, userRow.passwordHash!),
      );
      if (!valid) {
        throw new AppError("UNAUTHORIZED", 401, "Invalid username or password");
      }

      const sessionToken = generateOpaqueToken(32);
      const refreshToken = generateOpaqueToken(32);
      const sessionId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
      const [tokenHash, refreshTokenHash] = await Promise.all([
        sha256Hex(sessionToken),
        sha256Hex(refreshToken),
      ]);

      await db.insert(sessions).values({
        id: sessionId,
        userId: userRow.id,
        tokenHash,
        refreshTokenHash,
        mode: input.mode,
        userAgent: c.req.header("User-Agent") ?? "",
        ipAddress: c.req.header("CF-Connecting-IP") ?? "",
        expiresAt,
      });

      const responseBody: AuthTokenResponse = {
        user: toUserDto(userRow),
      };

      if (input.mode === "cookie") {
        const isHttps = new URL(c.req.url).protocol === "https:";
        setCookie(c, SESSION_COOKIE_NAME, sessionToken, {
          path: "/",
          httpOnly: true,
          secure: isHttps,
          sameSite: "Lax",
          maxAge: SESSION_TTL_SECONDS,
        });
      } else {
        const secret = await getOrCreateSigningSecret(db, c.env.JWT_SECRET, c.env.DB);
        responseBody.accessToken = await timing.time("token_sign", () =>
          signAccessToken({ sub: userRow.id, sid: sessionId }, secret, ACCESS_TOKEN_TTL_SECONDS),
        );
        responseBody.refreshToken = refreshToken;
        responseBody.expiresIn = ACCESS_TOKEN_TTL_SECONDS;
      }

      return c.json(responseBody);
    },
  );

  app.post(
    "/refresh",
    vValidator("json", RefreshTokenSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid refresh token payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const db = c.get("db");
      const { refreshToken } = c.req.valid("json");
      const refreshHash = await sha256Hex(refreshToken);
      const nowIso = new Date().toISOString();

      const rows = await db
        .select({ session: sessions, user: users })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(
          and(
            eq(sessions.refreshTokenHash, refreshHash),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, nowIso),
          ),
        )
        .limit(1);

      const hit = rows[0];
      if (hit?.user.status !== "active") {
        throw new AppError("UNAUTHORIZED", 401, "Invalid or expired refresh token");
      }

      const nextRefresh = generateOpaqueToken(32);
      const nextExpiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

      await db
        .update(sessions)
        .set({
          refreshTokenHash: await sha256Hex(nextRefresh),
          expiresAt: nextExpiresAt,
        })
        .where(eq(sessions.id, hit.session.id));

      const secret = await getOrCreateSigningSecret(db, c.env.JWT_SECRET, c.env.DB);
      const accessToken = await signAccessToken(
        { sub: hit.user.id, sid: hit.session.id },
        secret,
        ACCESS_TOKEN_TTL_SECONDS,
      );

      const body: AuthTokenResponse = {
        user: toUserDto(hit.user),
        accessToken,
        refreshToken: nextRefresh,
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      };
      return c.json(body);
    },
  );

  app.post("/logout", async (c) => {
    const sessionId = c.get("sessionId");
    if (sessionId) {
      await c
        .get("db")
        .update(sessions)
        .set({ revokedAt: new Date().toISOString() })
        .where(eq(sessions.id, sessionId));
    }
    deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
    return c.json({ ok: true });
  });

  app.get("/me", requireAuth, (c) => {
    const user = c.get("user")!;
    const authMode = c.get("authMode") ?? "cookie";
    const body: AuthMeResponse = { user, authMode };
    return c.json(body);
  });

  app.patch(
    "/profile",
    requireAuth,
    vValidator("json", UpdateProfileSchema, (result, c) => {
      if (!result.success) {
        return c.json(
          errorPayload("VALIDATION_ERROR", "Invalid profile update payload", result.issues),
          400,
        );
      }
    }),
    async (c) => {
      const actor = c.get("user")!;
      const db = c.get("db");
      const input = c.req.valid("json");

      const found = await db.select().from(users).where(eq(users.id, actor.id)).limit(1);
      const current = found[0];
      if (!current) {
        throw new AppError("NOT_FOUND", 404, "User not found");
      }

      const updates: Partial<typeof users.$inferInsert> = {
        updatedAt: new Date().toISOString(),
      };

      if (input.displayName !== undefined) {
        updates.displayName = input.displayName;
      }
      if (input.email !== undefined) {
        updates.email = input.email === "" ? null : input.email;
      }
      if (input.avatarUrl !== undefined) {
        const trimmedAvatar = input.avatarUrl?.trim() ?? "";
        if (!trimmedAvatar) {
          updates.avatarUrl = null;
        } else if (trimmedAvatar.startsWith("/blob/") || /^https?:\/\//i.test(trimmedAvatar)) {
          updates.avatarUrl = trimmedAvatar;
        } else {
          throw new AppError(
            "VALIDATION_ERROR",
            400,
            "Avatar URL must be an http(s) URL or /blob/ path",
          );
        }
      }

      if (input.newPassword !== undefined) {
        if (current.passwordHash) {
          if (!input.currentPassword) {
            throw new AppError("VALIDATION_ERROR", 400, "Current password is required");
          }
          const matches = await verifyPassword(input.currentPassword, current.passwordHash);
          if (!matches) {
            throw new AppError("VALIDATION_ERROR", 400, "Current password is incorrect");
          }
        }
        updates.passwordHash = await hashPassword(input.newPassword);
      }

      const updated = await db.update(users).set(updates).where(eq(users.id, actor.id)).returning();
      const row = updated[0];
      if (!row) {
        throw new AppError("INTERNAL_ERROR", 500, "Failed to update profile");
      }

      let cacheEpoch: number | undefined;
      if (
        (input.displayName !== undefined && input.displayName !== current.displayName) ||
        (input.avatarUrl !== undefined && updates.avatarUrl !== current.avatarUrl)
      ) {
        cacheEpoch = await bumpCacheEpoch(db);
      }

      return c.json({ user: toUserDto(row), cacheEpoch });
    },
  );

  return app;
}
