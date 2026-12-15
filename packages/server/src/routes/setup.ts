import { vValidator } from "@hono/valibot-validator";
import {
  type AuthTokenResponse,
  SetupInitialAdminSchema,
  type SetupStatusResponse,
  type UserDTO,
} from "@rin/contracts";
import { SETTING_KEYS } from "@rin/core";
import { sessions, siteSettings, users } from "@rin/db";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import {
  generateOpaqueToken,
  getOrCreateSigningSecret,
  hashPassword,
  sha256Hex,
  signAccessToken,
} from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError, validationErrorResponse } from "../errors.ts";
import { SESSION_COOKIE_NAME } from "../middleware/auth.ts";
import { invalidateFeatureStatesCache } from "../middleware/feature.ts";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14; // 14 days
const ACCESS_TOKEN_TTL_SECONDS = 60 * 15; // 15 minutes

async function isSiteInitialized(
  db: ReturnType<typeof import("@rin/db").createDb>,
): Promise<boolean> {
  try {
    const rows = await db
      .select({ valueJson: siteSettings.valueJson })
      .from(siteSettings)
      .where(eq(siteSettings.key, SETTING_KEYS.SITE_INITIALIZED))
      .limit(1);
    return rows[0]?.valueJson === "true";
  } catch {
    return false;
  }
}

export function createSetupRoutes() {
  const app = new Hono<ServerEnv>();

  app.get("/status", async (c) => {
    const initialized = await isSiteInitialized(c.get("db"));
    const body: SetupStatusResponse = {
      initialized,
      embeddedAdminEnabled: c.env.RIN_DISABLE_EMBEDDED_ADMIN !== "true",
    };
    return c.json(body);
  });

  app.post(
    "/",
    vValidator("json", SetupInitialAdminSchema, (result, c) => {
      if (!result.success) {
        return validationErrorResponse(c, "setup.invalidInput", result.issues);
      }
    }),
    async (c) => {
      const db = c.get("db");
      if (await isSiteInitialized(db)) {
        throw new AppError("CONFLICT", 409, "setup.alreadyInitialized");
      }

      const input = c.req.valid("json");
      const passwordHash = await hashPassword(input.password);

      const insertedUsers = await db
        .insert(users)
        .values({
          username: input.username,
          displayName: input.displayName || input.username,
          email: input.email ?? null,
          passwordHash,
          role: "admin",
          status: "active",
        })
        .returning();

      const adminUser = insertedUsers[0];
      if (!adminUser) {
        throw new AppError("INTERNAL_ERROR", 500, "setup.createAdminFailed");
      }

      const signingSecret = c.env.JWT_SECRET || generateOpaqueToken(32);
      const settingsToInsert = [
        { key: SETTING_KEYS.SITE_INITIALIZED, valueJson: "true", isPublic: true },
        { key: SETTING_KEYS.SITE_NAME, valueJson: JSON.stringify(input.siteName), isPublic: true },
        {
          key: SETTING_KEYS.SITE_DESCRIPTION,
          valueJson: JSON.stringify(input.siteDescription),
          isPublic: true,
        },
        { key: SETTING_KEYS.THEME_ACTIVE, valueJson: JSON.stringify("classic"), isPublic: true },
        {
          key: SETTING_KEYS.I18N_CONFIG,
          valueJson: JSON.stringify({
            defaultLocale: input.defaultLocale,
            enabledLocales:
              input.defaultLocale === "en" ? ["en", "zh-CN"] : [input.defaultLocale, "en"],
            showUntranslatedInList: false,
          }),
          isPublic: true,
        },
        { key: SETTING_KEYS.CACHE_EPOCH, valueJson: "1", isPublic: true },
        {
          key: SETTING_KEYS.AUTH_SIGNING_SECRET,
          valueJson: JSON.stringify(signingSecret),
          isPublic: false,
        },
      ];

      for (const setting of settingsToInsert) {
        await db
          .insert(siteSettings)
          .values(setting)
          .onConflictDoUpdate({
            target: siteSettings.key,
            set: { valueJson: setting.valueJson, isPublic: setting.isPublic },
          });
      }

      const sessionToken = generateOpaqueToken(32);
      const refreshToken = generateOpaqueToken(32);
      const sessionId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

      await db.insert(sessions).values({
        id: sessionId,
        userId: adminUser.id,
        tokenHash: await sha256Hex(sessionToken),
        refreshTokenHash: await sha256Hex(refreshToken),
        mode: input.mode,
        userAgent: c.req.header("User-Agent") ?? "",
        ipAddress: c.req.header("CF-Connecting-IP") ?? "",
        expiresAt,
      });

      const userDto: UserDTO = {
        id: adminUser.id,
        username: adminUser.username,
        displayName: adminUser.displayName,
        email: adminUser.email,
        avatarUrl: adminUser.avatarUrl,
        role: adminUser.role,
        status: adminUser.status,
        createdAt: adminUser.createdAt,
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
    },
  );

  return app;
}
