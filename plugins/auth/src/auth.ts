import {
  type AuthMeResponse,
  type AuthTokenResponse,
  type InferOutput,
  LoginSchema,
  RefreshTokenSchema,
  UpdateProfileSchema,
} from "@openrin/contracts";
import { deleteCookie, Router, setCookie } from "@openrin/contracts/router";
import {
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  SETTING_KEYS,
} from "@openrin/core";
import { findOne, prepInsert, prepUpdate, type TableRow, updateRow } from "@openrin/db";
import type { ServerEnv } from "@openrin/server";
import { invalidateAuthCache, requireAuth, SESSION_COOKIE_NAME } from "@openrin/server/auth";
import {
  generateOpaqueToken,
  getOrCreateSigningSecret,
  hashPassword,
  needsPasswordRehash,
  sha256Hex,
  signAccessToken,
  verifyPassword,
} from "@openrin/server/crypto";
import { AppError, validateJson } from "@openrin/server/errors";
import { rateLimit } from "@openrin/server/rate-limit";
import { toUserDto } from "@openrin/server/utils";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;
const ACCESS_TOKEN_TTL_SECONDS = 60 * 15;

interface SessionIdRow {
  id: string;
}

interface SecretRow {
  value_json: string;
}

function parseStoredSecret(row: SecretRow | undefined): string | undefined {
  if (!row?.value_json) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(row.value_json);
    return typeof parsed === "string" && parsed.length >= 16 ? parsed : undefined;
  } catch {
    return undefined;
  }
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

      const sessionToken = generateOpaqueToken(32);
      const refreshToken = generateOpaqueToken(32);
      const sessionId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
      const shouldUpgradeHash = needsPasswordRehash(userRow.password_hash!);
      const [tokenHash, refreshTokenHash, upgradedHash] = await Promise.all([
        sha256Hex(sessionToken),
        sha256Hex(refreshToken),
        shouldUpgradeHash ? hashPassword(input.password) : Promise.resolve(null),
      ]);

      await db.batch([
        prepInsert(db, "sessions", {
          id: sessionId,
          user_id: userRow.id,
          token_hash: tokenHash,
          refresh_token_hash: refreshTokenHash,
          mode: input.mode,
          user_agent: c.req.header("User-Agent") ?? "",
          ip_address: c.req.header("CF-Connecting-IP") ?? "",
          expires_at: expiresAt,
          created_at: nowIso,
        }),
        ...(upgradedHash
          ? [
              prepUpdate(
                db,
                "users",
                { password_hash: upgradedHash, updated_at: nowIso },
                { id: userRow.id },
              ),
            ]
          : []),
      ]);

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
        const secret = await getOrCreateSigningSecret(db, envSecret ?? preloadedSecret, c.env.DB);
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
