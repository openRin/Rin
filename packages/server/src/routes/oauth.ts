import { readSetting, SETTING_KEYS } from "@openrin/core";
import { insertRow, prepInsert } from "@openrin/db";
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
const OAUTH_CONFIG_CACHE_TTL_MS = 30_000;

const githubOAuthConfigCache = new WeakMap<
  D1Database,
  { value: StoredGitHubOAuthConfig; expiresAt: number }
>();

export function invalidateOAuthConfigCache(d1?: D1Database): void {
  if (d1) {
    githubOAuthConfigCache.delete(d1);
  }
}

async function readCachedGitHubOAuthConfig(
  db: D1Database,
  cacheKey?: D1Database,
): Promise<StoredGitHubOAuthConfig> {
  const now = Date.now();
  if (cacheKey) {
    const cached = githubOAuthConfigCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
  }
  const value = await readSetting<StoredGitHubOAuthConfig>(db, SETTING_KEYS.OAUTH_GITHUB, {
    enabled: false,
    clientId: "",
    clientSecret: "",
  });
  if (cacheKey) {
    githubOAuthConfigCache.set(cacheKey, { value, expiresAt: now + OAUTH_CONFIG_CACHE_TTL_MS });
  }
  return value;
}

function sanitizeRedirectTarget(raw: string | undefined): string {
  if (!raw?.startsWith("/") || raw.startsWith("//")) {
    return "/";
  }
  return raw;
}

function buildCleanUsername(base: string): string {
  return base.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "user";
}

function buildFallbackUsername(clean: string): string {
  const suffix = generateOpaqueToken(4)
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 6);
  return `${clean}_${suffix}`;
}

export function createOAuthRoutes() {
  const app = new Router<ServerEnv>();

  app.get("/providers", async (c) => {
    const github = await readCachedGitHubOAuthConfig(c.get("db"), c.env.DB);
    const providers = [];
    if (github.enabled && github.clientId && github.clientSecret) {
      providers.push({ id: "github", name: "GitHub" });
    }
    return c.json({ providers });
  });

  app.get("/github", async (c) => {
    const cfg = await readCachedGitHubOAuthConfig(c.get("db"), c.env.DB);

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
    const cfg = await readCachedGitHubOAuthConfig(db, c.env.DB);
    if (!cfg.enabled || !cfg.clientId || !cfg.clientSecret) {
      throw new AppError("BAD_REQUEST", 400, "oauth.githubNotConfigured");
    }

    const provider = new GitHubOAuthProvider(cfg.clientId, cfg.clientSecret);
    const origin = new URL(c.req.url).origin;
    const callbackUrl = `${origin}/api/v1/auth/oauth/github/callback`;
    const profile = await provider.exchangeCodeForProfile(code, callbackUrl);

    const cleanUsername = buildCleanUsername(profile.username);
    const lookupBatch = await db.batch([
      db
        .prepare(
          "SELECT u.id, u.status FROM oauth_accounts oa INNER JOIN users u ON oa.user_id = u.id WHERE oa.provider = 'github' AND oa.provider_user_id = ? LIMIT 1",
        )
        .bind(profile.providerUserId),
      db
        .prepare("SELECT 1 AS exists_flag FROM users WHERE username = ? LIMIT 1")
        .bind(cleanUsername),
    ]);

    const userRow = lookupBatch[0]?.results?.[0] as { id: number; status: string } | undefined;
    if (userRow && userRow.status !== "active") {
      throw new AppError("FORBIDDEN", 403, "auth.accountDisabled");
    }

    const sessionToken = generateOpaqueToken(32);
    const tokenHash = await sha256Hex(sessionToken);
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
    const nowIso = new Date().toISOString();

    if (userRow) {
      await insertRow(db, "sessions", {
        id: crypto.randomUUID(),
        user_id: userRow.id,
        token_hash: tokenHash,
        mode: "cookie",
        user_agent: c.req.header("User-Agent") ?? "",
        ip_address: c.req.header("CF-Connecting-IP") ?? "",
        expires_at: expiresAt,
        created_at: nowIso,
      });
    } else {
      const usernameExists = Boolean(lookupBatch[1]?.results?.[0]);
      const username = usernameExists ? buildFallbackUsername(cleanUsername) : cleanUsername;
      await db.batch([
        prepInsert(db, "users", {
          username,
          display_name: profile.displayName,
          email: profile.email,
          avatar_url: profile.avatarUrl,
          role: "member",
          status: "active",
          created_at: nowIso,
          updated_at: nowIso,
        }),
        db
          .prepare(
            "INSERT INTO oauth_accounts (user_id, provider, provider_user_id, created_at) VALUES ((SELECT id FROM users WHERE username = ? LIMIT 1), 'github', ?, ?)",
          )
          .bind(username, profile.providerUserId, nowIso),
        db
          .prepare(
            "INSERT INTO sessions (id, user_id, token_hash, mode, user_agent, ip_address, expires_at, created_at) VALUES (?, (SELECT id FROM users WHERE username = ? LIMIT 1), ?, 'cookie', ?, ?, ?, ?)",
          )
          .bind(
            crypto.randomUUID(),
            username,
            tokenHash,
            c.req.header("User-Agent") ?? "",
            c.req.header("CF-Connecting-IP") ?? "",
            expiresAt,
            nowIso,
          ),
      ]);
    }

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
