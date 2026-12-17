import type { AuthTokenResponse } from "@openrin/contracts";
import { setCookie } from "@openrin/contracts/router";
import { prepInsert, prepUpdate, type TableRow } from "@openrin/db";
import { SESSION_COOKIE_NAME } from "@openrin/server/auth";
import {
  generateOpaqueToken,
  getOrCreateSigningSecret,
  hashPassword,
  needsPasswordRehash,
  sha256Hex,
  signAccessToken,
} from "@openrin/server/crypto";
import { toUserDto } from "@openrin/server/utils";

export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14;
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 15;

export interface SecretRow {
  value_json: string;
}

export function parseStoredSecret(row: SecretRow | undefined): string | undefined {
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

export async function issueLoginSession(opts: {
  c: {
    req: { url: string; header: (name: string) => string | undefined };
    env: { DB: D1Database };
    get: (key: "db" | "timing") => unknown;
    header: (name: string, val: string, opts?: { append?: boolean }) => void;
  };
  db: D1Database;
  userRow: TableRow<"users">;
  password: string;
  mode: "cookie" | "token";
  envSecret: string | undefined;
  preloadedSecret: string | undefined;
}): Promise<AuthTokenResponse> {
  const { c, db, userRow, password, mode, envSecret, preloadedSecret } = opts;
  const sessionToken = generateOpaqueToken(32);
  const refreshToken = generateOpaqueToken(32);
  const sessionId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  const shouldUpgradeHash = needsPasswordRehash(userRow.password_hash!);
  const [tokenHash, refreshTokenHash, upgradedHash] = await Promise.all([
    sha256Hex(sessionToken),
    sha256Hex(refreshToken),
    shouldUpgradeHash ? hashPassword(password) : Promise.resolve(null),
  ]);

  await db.batch([
    prepInsert(db, "sessions", {
      id: sessionId,
      user_id: userRow.id,
      token_hash: tokenHash,
      refresh_token_hash: refreshTokenHash,
      mode,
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

  if (mode === "cookie") {
    const isHttps = new URL(c.req.url).protocol === "https:";
    setCookie(c as Parameters<typeof setCookie>[0], SESSION_COOKIE_NAME, sessionToken, {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "Lax",
      maxAge: SESSION_TTL_SECONDS,
    });
  } else {
    const timing = c.get("timing") as {
      time: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
    };
    const secret = await getOrCreateSigningSecret(db, envSecret ?? preloadedSecret, c.env.DB);
    responseBody.accessToken = await timing.time("token_sign", () =>
      signAccessToken({ sub: userRow.id, sid: sessionId }, secret, ACCESS_TOKEN_TTL_SECONDS),
    );
    responseBody.refreshToken = refreshToken;
    responseBody.expiresIn = ACCESS_TOKEN_TTL_SECONDS;
  }

  return responseBody;
}
