import {
  type AuthMeResponse,
  type AuthTokenResponse,
  type InferOutput,
  LoginSchema,
  RefreshTokenSchema,
  UpdateProfileSchema,
} from "@openrin/contracts";
import { deleteCookie, Router } from "@openrin/contracts/router";
import {
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  SETTING_KEYS,
} from "@openrin/core";
import { findOne, prepUpdate, type TableRow, updateRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { invalidateAuthCache, requireAuth, SESSION_COOKIE_NAME } from "@openrin/server/auth";
import {
  generateOpaqueToken,
  getOrCreateSigningSecret,
  hashPassword,
  sha256Hex,
  signAccessToken,
  verifyPassword,
} from "@openrin/server/crypto";
import { AppError, validateJson } from "@openrin/server/errors";
import { rateLimit } from "@openrin/server/rate-limit";
import { toUserDto } from "@openrin/server/utils";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  issueLoginSession,
  parseStoredSecret,
  SESSION_TTL_SECONDS,
  type SecretRow,
} from "./auth-session.ts";

interface SessionIdRow {
  id: string;
}

export function createAuthRoutes() {
  const app = new Router<ServerEnv>();

  app.post(
    "/login",
    rateLimit({ scope: "auth:login", limit: 60, windowSec: 60 }),
    validateJson(LoginSchema, "auth.invalidLoginPayload"),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof LoginSchema>>("json");

      const envSecret =
        c.env.JWT_SECRET && c.env.JWT_SECRET.length >= 16 ? c.env.JWT_SECRET : undefined;
      const needDbSecret = input.mode !== "cookie" && !envSecret;
      const readBatch = await db.batch([
        db.prepare("SELECT * FROM users WHERE username = ? LIMIT 1").bind(input.username),
        ...(needDbSecret
          ? [
              db
                .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
                .bind(SETTING_KEYS.AUTH_SIGNING_SECRET),
            ]
          : []),
      ]);
      const userRow = readBatch[0]?.results?.[0] as TableRow<"users"> | undefined;
      const preloadedSecret = needDbSecret
        ? parseStoredSecret(readBatch[1]?.results?.[0] as SecretRow | undefined)
        : undefined;

      if (!userRow?.password_hash || userRow.status !== "active") {
        throw new AppError("UNAUTHORIZED", 401, "auth.invalidCredentials");
      }

      const timing = c.get("timing");
      const valid = await timing.time("kdf_verify", () =>
        verifyPassword(input.password, userRow.password_hash!),
      );
      if (!valid) {
        throw new AppError("UNAUTHORIZED", 401, "auth.invalidCredentials");
      }

      const responseBody = await issueLoginSession({
        c,
        db,
        userRow,
        password: input.password,
        mode: input.mode,
        envSecret,
        preloadedSecret,
      });

      return c.json(responseBody);
    },
  );

  app.post(
    "/refresh",
    rateLimit({ scope: "auth:refresh", limit: 60, windowSec: 60 }),
    validateJson(RefreshTokenSchema, "auth.invalidRefreshPayload"),
    async (c) => {
      const db = c.get("db");
      const { refreshToken } = c.req.valid<InferOutput<typeof RefreshTokenSchema>>("json");
      const nextRefresh = generateOpaqueToken(32);
      const nextExpiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
      const [refreshHash, nextRefreshHash] = await Promise.all([
        sha256Hex(refreshToken),
        sha256Hex(nextRefresh),
      ]);
      const nowIso = new Date().toISOString();
      const envSecret =
        c.env.JWT_SECRET && c.env.JWT_SECRET.length >= 16 ? c.env.JWT_SECRET : undefined;

      const batchResults = await db.batch([
        db
          .prepare(
            "UPDATE sessions SET refresh_token_hash = ?, expires_at = ? WHERE refresh_token_hash = ? AND revoked_at IS NULL AND expires_at > ? AND EXISTS (SELECT 1 FROM users u WHERE u.id = sessions.user_id AND u.status = 'active') RETURNING id",
          )
          .bind(nextRefreshHash, nextExpiresAt, refreshHash, nowIso),
        db
          .prepare(
            "SELECT u.* FROM sessions s INNER JOIN users u ON s.user_id = u.id WHERE s.refresh_token_hash = ? LIMIT 1",
          )
          .bind(nextRefreshHash),
        ...(!envSecret
          ? [
              db
                .prepare("SELECT value_json FROM site_settings WHERE key = ? LIMIT 1")
                .bind(SETTING_KEYS.AUTH_SIGNING_SECRET),
            ]
          : []),
      ]);

      const updatedSession = batchResults[0]?.results?.[0] as SessionIdRow | undefined;
      const hitUser = batchResults[1]?.results?.[0] as TableRow<"users"> | undefined;
      if (!updatedSession?.id || hitUser?.status !== "active") {
        throw new AppError("UNAUTHORIZED", 401, "auth.invalidRefreshToken");
      }

      const preloadedSecret = !envSecret
        ? parseStoredSecret(batchResults[2]?.results?.[0] as SecretRow | undefined)
        : undefined;
      const secret = await getOrCreateSigningSecret(db, envSecret ?? preloadedSecret, c.env.DB);
      const accessToken = await signAccessToken(
        { sub: hitUser.id, sid: updatedSession.id },
        secret,
        ACCESS_TOKEN_TTL_SECONDS,
      );

      const body: AuthTokenResponse = {
        user: toUserDto(hitUser),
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
      await updateRow(
        c.get("db"),
        "sessions",
        { revoked_at: new Date().toISOString() },
        { id: sessionId },
      );
    }
    invalidateAuthCache(c.env.DB);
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
    validateJson(UpdateProfileSchema, "auth.invalidProfilePayload"),
    async (c) => {
      const actor = c.get("user")!;
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof UpdateProfileSchema>>("json");

      let nextAvatarUrl: string | null | undefined;
      if (input.avatarUrl !== undefined) {
        const trimmedAvatar = input.avatarUrl?.trim() ?? "";
        if (!trimmedAvatar) {
          nextAvatarUrl = null;
        } else if (trimmedAvatar.startsWith("/blob/") || /^https?:\/\//i.test(trimmedAvatar)) {
          nextAvatarUrl = trimmedAvatar;
        } else {
          throw new AppError("VALIDATION_ERROR", 400, "users.invalidAvatarUrl");
        }
      }

      let nextPasswordHash: string | undefined;
      if (input.newPassword !== undefined) {
        const current = await findOne(db, "users", { id: actor.id });
        if (!current) {
          throw new AppError("NOT_FOUND", 404, "users.notFound");
        }
        if (current.password_hash) {
          if (!input.currentPassword) {
            throw new AppError("VALIDATION_ERROR", 400, "auth.currentPasswordRequired");
          }
          const matches = await verifyPassword(input.currentPassword, current.password_hash);
          if (!matches) {
            throw new AppError("VALIDATION_ERROR", 400, "auth.currentPasswordIncorrect");
          }
        }
        nextPasswordHash = await hashPassword(input.newPassword);
      }

      const shouldBumpEpoch =
        (input.displayName !== undefined && input.displayName !== actor.displayName) ||
        (input.avatarUrl !== undefined && nextAvatarUrl !== actor.avatarUrl);
      const nowIso = new Date().toISOString();

      const updateResults = await db.batch([
        prepUpdate(
          db,
          "users",
          {
            updated_at: nowIso,
            display_name: input.displayName,
            email: input.email === "" ? null : input.email,
            avatar_url: nextAvatarUrl,
            password_hash: nextPasswordHash,
          },
          { id: actor.id },
          { returning: true },
        ),
        ...(shouldBumpEpoch ? [prepareCacheEpochBumpStatement(db, nowIso)] : []),
      ]);

      const row = updateResults[0]?.results?.[0] as TableRow<"users"> | undefined;
      if (!row) {
        throw new AppError("NOT_FOUND", 404, "users.notFound");
      }
      invalidateAuthCache(c.env.DB);

      const cacheEpoch = shouldBumpEpoch
        ? parseCacheEpochFromBatchResult(updateResults[1])
        : undefined;

      return c.json({ user: toUserDto(row), cacheEpoch });
    },
  );

  return app;
}
