import { readSetting, SETTING_KEYS } from "@openrin/core";
import { findOne, insertRow, prepInsert, queryOne, sql } from "@openrin/db";
import { generateOpaqueToken, sha256Hex } from "../crypto.ts";
import type { ServerEnv } from "../env.ts";
import { AppError } from "../errors.ts";
import { SESSION_COOKIE_NAME } from "../middleware/auth.ts";
import { GitHubOAuthProvider } from "../oauth/github.ts";
import { deleteCookie, getCookie, Router, setCookie } from "../router.ts";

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

async function resolveUniqueUsername(db: D1Database, base: string): Promise<string> {
  const clean = base.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "user";
  const existing = await findOne(db, "users", { username: clean });
  if (!existing) {
    return clean;
  }
  const suffix = generateOpaqueToken(4)
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 6);
  return `${clean}_${suffix}`;
}

export function createOAuthRoutes() {
  const app = new Router<ServerEnv>();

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
      throw new AppError("BAD_REQUEST", 400, "oauth.githubNotConfigured");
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
      throw new AppError("BAD_REQUEST", 400, "oauth.invalidState");
    }

    const db = c.get("db");
    const cfg = await readSetting<StoredGitHubOAuthConfig>(db, SETTING_KEYS.OAUTH_GITHUB, {
      enabled: false,
      clientId: "",
      clientSecret: "",
    });
    if (!cfg.enabled || !cfg.clientId || !cfg.clientSecret) {
      throw new AppError("BAD_REQUEST", 400, "oauth.githubNotConfigured");
    }

    const provider = new GitHubOAuthProvider(cfg.clientId, cfg.clientSecret);
    const origin = new URL(c.req.url).origin;
    const callbackUrl = `${origin}/api/v1/auth/oauth/github/callback`;
    const profile = await provider.exchangeCodeForProfile(code, callbackUrl);

    let userRow = await queryOne<{ id: number; status: string }>(
      db,
      sql`SELECT u.id, u.status FROM oauth_accounts oa INNER JOIN users u ON oa.user_id = u.id WHERE oa.provider = 'github' AND oa.provider_user_id = ${profile.providerUserId} LIMIT 1`,
    );

    if (!userRow) {
      const username = await resolveUniqueUsername(db, profile.username);
      const nowIso = new Date().toISOString();
      userRow = await insertRow(db, "users", {
        username,
        display_name: profile.displayName,
        email: profile.email,
        avatar_url: profile.avatarUrl,
        role: "member",
        status: "active",
        created_at: nowIso,
        updated_at: nowIso,
      });

      await insertRow(db, "oauth_accounts", {
        user_id: userRow.id,
        provider: "github",
        provider_user_id: profile.providerUserId,
        created_at: nowIso,
      });
    }

    if (userRow.status !== "active") {
      throw new AppError("FORBIDDEN", 403, "auth.accountDisabled");
    }

    const sessionToken = generateOpaqueToken(32);
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

    await db.batch([
      prepInsert(db, "sessions", {
        id: crypto.randomUUID(),
        user_id: userRow.id,
        token_hash: await sha256Hex(sessionToken),
        mode: "cookie",
        user_agent: c.req.header("User-Agent") ?? "",
        ip_address: c.req.header("CF-Connecting-IP") ?? "",
        expires_at: expiresAt,
        created_at: new Date().toISOString(),
      }),
    ]);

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
