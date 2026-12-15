import {
  type AuthTokenResponse,
  type InferOutput,
  type Role,
  SetupInitialAdminSchema,
  type SetupStatusResponse,
  type UserDTO,
  type UserStatus,
} from "@openrin/contracts";
import { SETTING_KEYS } from "@openrin/core";
import { findOne, insertRow, prepInsert } from "@openrin/db";
import {
  generateOpaqueToken,
  getOrCreateSigningSecret,
  hashPassword,
  sha256Hex,
  signAccessToken,
} from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validateJson } from "../errors.ts";
import { SESSION_COOKIE_NAME } from "../middleware/auth.ts";
import { invalidateFeatureStatesCache } from "../middleware/feature.ts";
import { Router, setCookie } from "../router.ts";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;
const ACCESS_TOKEN_TTL_SECONDS = 60 * 15;

async function isSiteInitialized(db: D1Database): Promise<boolean> {
  try {
    const row = await findOne(db, "site_settings", { key: SETTING_KEYS.SITE_INITIALIZED });
    return row?.value_json === "true";
  } catch {
    return false;
  }
}

export function createSetupRoutes() {
  const app = new Router<ServerEnv>();

  app.get("/status", async (c) => {
    const initialized = await isSiteInitialized(c.get("db"));
    const body: SetupStatusResponse = {
      initialized,
      embeddedAdminEnabled: c.env.RIN_DISABLE_EMBEDDED_ADMIN !== "true",
    };
    return c.json(body);
  });

  app.post("/", validateJson(SetupInitialAdminSchema, "setup.invalidInput"), async (c) => {
    const db = c.get("db");
    if (await isSiteInitialized(db)) {
      throw new AppError("CONFLICT", 409, "setup.alreadyInitialized");
    }

    const input = c.req.valid<InferOutput<typeof SetupInitialAdminSchema>>("json");
    const passwordHash = await hashPassword(input.password);
    const nowIso = new Date().toISOString();

    const adminUser = await insertRow(db, "users", {
      username: input.username,
      display_name: input.displayName || input.username,
      email: input.email ?? null,
      password_hash: passwordHash,
      role: "admin",
      status: "active",
      created_at: nowIso,
      updated_at: nowIso,
    });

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
          showUntranslatedInList: false,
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

    await db.batch([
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
      prepInsert(db, "sessions", {
        id: sessionId,
        user_id: adminUser.id,
        token_hash: tokenHash,
        refresh_token_hash: refreshTokenHash,
        mode: input.mode,
        user_agent: c.req.header("User-Agent") ?? "",
        ip_address: c.req.header("CF-Connecting-IP") ?? "",
        expires_at: expiresAt,
        created_at: nowIso,
      }),
    ]);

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

    invalidateFeatureStatesCache(c.env.DB);
    return c.json(responseBody, 201);
  });

  return app;
}
