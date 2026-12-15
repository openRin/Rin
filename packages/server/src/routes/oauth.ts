import { readSetting, SETTING_KEYS } from "@rin/core";
import { oauthAccounts, sessions, users } from "@rin/db";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { generateOpaqueToken, sha256Hex } from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { SESSION_COOKIE_NAME } from "../middleware/auth.ts";
import { GitHubOAuthProvider } from "../oauth/github.ts";

export interface StoredGitHubOAuthConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
}

const OAUTH_STATE_COOKIE = "rin_oauth_state";
const OAUTH_REDIRECT_COOKIE = "rin_oauth_redirect";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;

function sanitizeRedirectTarget(raw: string | undefined): string {
  if (!raw?.startsWith("/") || raw.startsWith("//")) {
    return "/";
  }
  return raw;
}

async function resolveUniqueUsername(
  db: ReturnType<typeof import("@rin/db").createDb>,
  base: string,
): Promise<string> {
  const clean = base.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "user";
  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, clean))
    .limit(1);
  if (existing.length === 0) {
    return clean;
  }
  const suffix = generateOpaqueToken(4)
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 6);
  return `${clean}_${suffix}`;
}

export function createOAuthRoutes() {
  const app = new Hono<ServerEnv>();

  app.get("/providers", async (c) => {
    const github = await readSetting<StoredGitHubOAuthConfig>(
      c.get("db"),
      SETTING_KEYS.OAUTH_GITHUB,
      { enabled: false, clientId: "", clientSecret: "" },
    );
    const providers = [];
    if (github.enabled && github.clientId && github.clientSecret) {
      providers.push({ id: "github", name: "GitHub" });
    }
    return c.json({ providers });
  });

  app.get("/github", async (c) => {
    const cfg = await readSetting<StoredGitHubOAuthConfig>(c.get("db"), SETTING_KEYS.OAUTH_GITHUB, {
      enabled: false,
      clientId: "",
      clientSecret: "",
    });

    if (!cfg.enabled || !cfg.clientId || !cfg.clientSecret) {
      throw new AppError("BAD_REQUEST", 400, "GitHub OAuth is not configured");
    }

    const provider = new GitHubOAuthProvider(cfg.clientId, cfg.clientSecret);
    const origin = new URL(c.req.url).origin;
    const isHttps = origin.startsWith("https:");
    const state = generateOpaqueToken(24);
    const redirectTarget = sanitizeRedirectTarget(c.req.query("redirect"));

    setCookie(c, OAUTH_STATE_COOKIE, state, {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "Lax",
      maxAge: 600,
    });
    setCookie(c, OAUTH_REDIRECT_COOKIE, redirectTarget, {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "Lax",
      maxAge: 600,
    });

    const callbackUrl = `${origin}/api/v1/auth/oauth/github/callback`;
    return c.redirect(provider.getAuthorizationUrl(callbackUrl, state), 302);
  });

  app.get("/github/callback", async (c) => {
    const code = c.req.query("code");
    const state = c.req.query("state");
    const expectedState = getCookie(c, OAUTH_STATE_COOKIE);
    const redirectTarget = sanitizeRedirectTarget(getCookie(c, OAUTH_REDIRECT_COOKIE));

    deleteCookie(c, OAUTH_STATE_COOKIE, { path: "/" });
    deleteCookie(c, OAUTH_REDIRECT_COOKIE, { path: "/" });

    if (!code || !state || !expectedState || state !== expectedState) {
      throw new AppError("BAD_REQUEST", 400, "Invalid OAuth state or missing code");
    }

    const db = c.get("db");
    const cfg = await readSetting<StoredGitHubOAuthConfig>(db, SETTING_KEYS.OAUTH_GITHUB, {
      enabled: false,
      clientId: "",
      clientSecret: "",
    });
    if (!cfg.enabled || !cfg.clientId || !cfg.clientSecret) {
      throw new AppError("BAD_REQUEST", 400, "GitHub OAuth is not configured");
    }

    const provider = new GitHubOAuthProvider(cfg.clientId, cfg.clientSecret);
    const origin = new URL(c.req.url).origin;
    const callbackUrl = `${origin}/api/v1/auth/oauth/github/callback`;
    const profile = await provider.exchangeCodeForProfile(code, callbackUrl);

    const existingLinks = await db
      .select({ user: users })
      .from(oauthAccounts)
      .innerJoin(users, eq(oauthAccounts.userId, users.id))
      .where(
        and(
          eq(oauthAccounts.provider, "github"),
          eq(oauthAccounts.providerUserId, profile.providerUserId),
        ),
      )
      .limit(1);

    let userRow = existingLinks[0]?.user;

    if (!userRow) {
      const username = await resolveUniqueUsername(db, profile.username);
      const inserted = await db
        .insert(users)
        .values({
          username,
          displayName: profile.displayName,
          email: profile.email,
          avatarUrl: profile.avatarUrl,
          role: "member",
          status: "active",
        })
        .returning();
      userRow = inserted[0];
      if (!userRow) {
        throw new AppError("INTERNAL_ERROR", 500, "Failed to create OAuth user");
      }

      await db.insert(oauthAccounts).values({
        userId: userRow.id,
        provider: "github",
        providerUserId: profile.providerUserId,
      });
    }

    if (userRow.status !== "active") {
      throw new AppError("FORBIDDEN", 403, "User account is disabled");
    }

    const sessionToken = generateOpaqueToken(32);
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

    await db.insert(sessions).values({
      id: crypto.randomUUID(),
      userId: userRow.id,
      tokenHash: await sha256Hex(sessionToken),
      mode: "cookie",
      userAgent: c.req.header("User-Agent") ?? "",
      ipAddress: c.req.header("CF-Connecting-IP") ?? "",
      expiresAt,
    });

    const isHttps = origin.startsWith("https:");
    setCookie(c, SESSION_COOKIE_NAME, sessionToken, {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "Lax",
      maxAge: SESSION_TTL_SECONDS,
    });

    return c.redirect(`${origin}${redirectTarget}`, 302);
  });

  return app;
}
