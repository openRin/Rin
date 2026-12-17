import {
  type AuthTokenResponse,
  type InferOutput,
  type Role,
  SetupInitialAdminSchema,
  type SetupStatusResponse,
  type UserDTO,
  type UserStatus,
} from "@openrin/contracts";
import { Router, setCookie } from "@openrin/contracts/router";
import { SETTING_KEYS } from "@openrin/core";
import { findOne, prepInsert, type TableRow } from "@openrin/db";
import { invalidateServerPluginSnapshot, type ServerEnv } from "@openrin/server";
import { SESSION_COOKIE_NAME } from "@openrin/server/auth";
import {
  generateOpaqueToken,
  getOrCreateSigningSecret,
  hashPassword,
  sha256Hex,
  signAccessToken,
} from "@openrin/server/crypto";
import { AppError, validateJson } from "@openrin/server/errors";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;
const ACCESS_TOKEN_TTL_SECONDS = 60 * 15;
let initializedCache = new WeakMap<D1Database, boolean>();

function isValidCacheKey(d1: unknown): d1 is D1Database {
  return Boolean(d1) && typeof d1 === "object";
}

export function invalidateSetupInitializedCache(d1?: D1Database | null): void {
  if (d1 !== undefined) {
    if (isValidCacheKey(d1)) {
      initializedCache.delete(d1);
    }
    return;
  }
  initializedCache = new WeakMap();
}

async function isSiteInitialized(db: D1Database, cacheKey?: D1Database | null): Promise<boolean> {
  if (isValidCacheKey(cacheKey) && initializedCache.get(cacheKey)) {
    return true;
  }
  try {
    const row = await findOne(db, "site_settings", { key: SETTING_KEYS.SITE_INITIALIZED });
    const initialized = row?.value_json === "true";
    if (initialized && isValidCacheKey(cacheKey)) {
      initializedCache.set(cacheKey, true);
    }
    return initialized;
  } catch {
    return false;
  }
}

export function createSetupRoutes() {
  const app = new Router<ServerEnv>();

  app.get("/status", async (c) => {
    const initialized = await isSiteInitialized(c.get("db"), c.env.DB);
    const body: SetupStatusResponse = {
      initialized,
      embeddedAdminEnabled: c.env.RIN_DISABLE_EMBEDDED_ADMIN !== "true",
    };
    return c.json(body);
  });

  app.post("/", validateJson(SetupInitialAdminSchema, "setup.invalidInput"), async (c) => {
    const db = c.get("db");
    const rawDb = c.get("rawDb");
    if (await isSiteInitialized(db, c.env.DB)) {
      throw new AppError("CONFLICT", 409, "setup.alreadyInitialized");
    }

    const { applyPendingMigrations } = await import("@openrin/db/migrations");
    await applyPendingMigrations(rawDb, c.get("pluginHost")?.getAllMigrations());
    if (await isSiteInitialized(rawDb, c.env.DB)) {
      throw new AppError("CONFLICT", 409, "setup.alreadyInitialized");
    }

    const input = c.req.valid<InferOutput<typeof SetupInitialAdminSchema>>("json");
    const passwordHash = await hashPassword(input.password);
    const nowIso = new Date().toISOString();

    const signingSecret = c.env.JWT_SECRET || generateOpaqueToken(32);
    const settingsToInsert: Array<[string, string, number]> = [
      [SETTING_KEYS.SITE_INITIALIZED, "true", 1],
      [SETTING_KEYS.SITE_NAME, JSON.stringify(input.siteName), 1],
      [SETTING_KEYS.SITE_DESCRIPTION, JSON.stringify(input.siteDescription), 1],
      [SETTING_KEYS.THEME_ACTIVE, JSON.stringify("classic"), 1],
      [
        SETTING_KEYS.I18N_CONFIG,
        JSON.stringify({
          defaultLocale: input.defaultLocale,
          enabledLocales:
            input.defaultLocale === "en" ? ["en", "zh-CN"] : [input.defaultLocale, "en"],
          showUntranslatedInList: true,
        }),
        1,
      ],
      [SETTING_KEYS.CACHE_EPOCH, "1", 1],
      [SETTING_KEYS.AUTH_SIGNING_SECRET, JSON.stringify(signingSecret), 0],
    ];

    const sessionToken = generateOpaqueToken(32);
    const refreshToken = generateOpaqueToken(32);
    const sessionId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
    const [tokenHash, refreshTokenHash] = await Promise.all([
      sha256Hex(sessionToken),
      sha256Hex(refreshToken),
    ]);

    const batchResults = await db.batch([
      prepInsert(
        db,
        "users",
        {
          username: input.username,
          display_name: input.displayName || input.username,
          email: input.email ?? null,
          password_hash: passwordHash,
          role: "admin",
          status: "active",
          created_at: nowIso,
          updated_at: nowIso,
        },
        { returning: true },
      ),
      ...settingsToInsert.map(([key, value_json, is_public]) =>
        prepInsert(
          db,
          "site_settings",
          { key, value_json, is_public, updated_at: nowIso },
          {
            onConflict:
              "(key) DO UPDATE SET value_json = excluded.value_json, is_public = excluded.is_public, updated_at = excluded.updated_at",
          },
        ),
      ),
      db
        .prepare(
          "INSERT INTO sessions (id, user_id, token_hash, refresh_token_hash, mode, user_agent, ip_address, expires_at, created_at) VALUES (?, (SELECT id FROM users WHERE username = ? LIMIT 1), ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          sessionId,
          input.username,
          tokenHash,
          refreshTokenHash,
          input.mode,
          c.req.header("User-Agent") ?? "",
          c.req.header("CF-Connecting-IP") ?? "",
          expiresAt,
          nowIso,
        ),
    ]);

    const adminUser = batchResults[0]?.results?.[0] as TableRow<"users"> | undefined;
    if (!adminUser) {
      throw new AppError("INTERNAL_ERROR", 500, "setup.failed");
    }
    if (isValidCacheKey(c.env.DB)) {
      initializedCache.set(c.env.DB, true);
    }

    const userDto: UserDTO = {
      id: adminUser.id,
      username: adminUser.username,
      displayName: adminUser.display_name,
      email: adminUser.email,
      avatarUrl: adminUser.avatar_url,
      role: adminUser.role as Role,
      status: adminUser.status as UserStatus,
      createdAt: adminUser.created_at,
    };

    const responseBody: AuthTokenResponse = { user: userDto };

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
      const secret = await getOrCreateSigningSecret(db, signingSecret);
      responseBody.accessToken = await signAccessToken(
        { sub: adminUser.id, sid: sessionId },
        secret,
        ACCESS_TOKEN_TTL_SECONDS,
      );
      responseBody.refreshToken = refreshToken;
      responseBody.expiresIn = ACCESS_TOKEN_TTL_SECONDS;
    }

    invalidateServerPluginSnapshot(c.env.DB);
    return c.json(responseBody, 201);
  });

  return app;
}
