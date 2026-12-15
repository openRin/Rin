import {
  type AuthMeResponse,
  type AuthTokenResponse,
  type InferOutput,
  LoginSchema,
  RefreshTokenSchema,
  type Role,
  UpdateProfileSchema,
  type UserDTO,
  type UserStatus,
} from "@openrin/contracts";
import { bumpCacheEpoch } from "@openrin/core";
import { findOne, insertRow, queryOne, sql, type TableRow, updateRow } from "@openrin/db";
import {
  generateOpaqueToken,
  getOrCreateSigningSecret,
  hashPassword,
  sha256Hex,
  signAccessToken,
  verifyPassword,
} from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { requireAuth, SESSION_COOKIE_NAME } from "../middleware/auth.ts";
import { rateLimit } from "../middleware/rate-limit.ts";
import { deleteCookie, Router, setCookie } from "../router.ts";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;
const ACCESS_TOKEN_TTL_SECONDS = 60 * 15;

interface RefreshHitRow extends TableRow<"users"> {
  session_id: string;
}

function toUserDto(row: TableRow<"users">): UserDTO {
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

export function createAuthRoutes() {
  const app = new Router<ServerEnv>();

  app.post(
    "/login",
    rateLimit({ scope: "auth:login", limit: 60, windowSec: 60 }),
    validateJson(LoginSchema, "auth.invalidLoginPayload"),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid<InferOutput<typeof LoginSchema>>("json");

      const userRow = await findOne(db, "users", { username: input.username });

      if (!userRow?.password_hash || userRow.status !== "active") {
        throw new AppError("UNAUTHORIZED", 401, "auth.invalidCredentials");
      }

      const timing = c.get("timing");
      const valid = await timing.time("pbkdf2", () =>
        verifyPassword(input.password, userRow.password_hash!),
      );
      if (!valid) {
        throw new AppError("UNAUTHORIZED", 401, "auth.invalidCredentials");
      }

      const sessionToken = generateOpaqueToken(32);
      const refreshToken = generateOpaqueToken(32);
      const sessionId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
      const [tokenHash, refreshTokenHash] = await Promise.all([
        sha256Hex(sessionToken),
        sha256Hex(refreshToken),
      ]);

      await insertRow(db, "sessions", {
        id: sessionId,
        user_id: userRow.id,
        token_hash: tokenHash,
        refresh_token_hash: refreshTokenHash,
        mode: input.mode,
        user_agent: c.req.header("User-Agent") ?? "",
        ip_address: c.req.header("CF-Connecting-IP") ?? "",
        expires_at: expiresAt,
        created_at: new Date().toISOString(),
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
    rateLimit({ scope: "auth:refresh", limit: 60, windowSec: 60 }),
    validateJson(RefreshTokenSchema, "auth.invalidRefreshPayload"),
    async (c) => {
      const db = c.get("db");
      const { refreshToken } = c.req.valid<InferOutput<typeof RefreshTokenSchema>>("json");
      const refreshHash = await sha256Hex(refreshToken);
      const nowIso = new Date().toISOString();

      const hit = await queryOne<RefreshHitRow>(
        db,
        sql`SELECT s.id AS session_id, u.* FROM sessions s INNER JOIN users u ON s.user_id = u.id WHERE s.refresh_token_hash = ${refreshHash} AND s.revoked_at IS NULL AND s.expires_at > ${nowIso} LIMIT 1`,
      );

      if (hit?.status !== "active") {
        throw new AppError("UNAUTHORIZED", 401, "auth.invalidRefreshToken");
      }

      const nextRefresh = generateOpaqueToken(32);
      const nextExpiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

      await updateRow(
        db,
        "sessions",
        { refresh_token_hash: await sha256Hex(nextRefresh), expires_at: nextExpiresAt },
        { id: hit.session_id },
      );

      const secret = await getOrCreateSigningSecret(db, c.env.JWT_SECRET, c.env.DB);
      const accessToken = await signAccessToken(
        { sub: hit.id, sid: hit.session_id },
        secret,
        ACCESS_TOKEN_TTL_SECONDS,
      );

      const body: AuthTokenResponse = {
        user: toUserDto(hit),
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

      const current = await findOne(db, "users", { id: actor.id });
      if (!current) {
        throw new AppError("NOT_FOUND", 404, "users.notFound");
      }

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

      const row = await updateRow(
        db,
        "users",
        {
          updated_at: new Date().toISOString(),
          display_name: input.displayName,
          email: input.email === "" ? null : input.email,
          avatar_url: nextAvatarUrl,
          password_hash: nextPasswordHash,
        },
        { id: actor.id },
      );
      if (!row) {
        throw new AppError("INTERNAL_ERROR", 500, "auth.profileUpdateFailed");
      }

      let cacheEpoch: number | undefined;
      if (
        (input.displayName !== undefined && input.displayName !== current.display_name) ||
        (input.avatarUrl !== undefined && nextAvatarUrl !== current.avatar_url)
      ) {
        cacheEpoch = await bumpCacheEpoch(db);
      }

      return c.json({ user: toUserDto(row), cacheEpoch });
    },
  );

  return app;
}
