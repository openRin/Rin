import { createDb } from "@rin/db";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { ServerEnv } from "../env.ts";

export const D1_BOOKMARK_COOKIE = "rin_d1_bm";
export const D1_BOOKMARK_HEADER = "X-D1-Bookmark";

const BOOKMARK_TTL_SECONDS = 60;
const BOOKMARK_PATTERN = /^[A-Za-z0-9._:-]{1,256}$/;
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function normalizeBookmark(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return BOOKMARK_PATTERN.test(trimmed) ? trimmed : null;
}

function createSessionScopedD1(baseDb: D1Database, session: D1DatabaseSession): D1Database {
  return {
    prepare(query: string) {
      return session.prepare(query);
    },
    batch<T = unknown>(statements: D1PreparedStatement[]) {
      return session.batch<T>(statements);
    },
    exec(query: string) {
      return baseDb.exec(query);
    },
    withSession(constraintOrBookmark?: string) {
      if (!constraintOrBookmark || constraintOrBookmark === "first-unconstrained") {
        return session;
      }
      return baseDb.withSession(constraintOrBookmark);
    },
    dump() {
      return baseDb.dump();
    },
  } as unknown as D1Database;
}

function attachBookmarkHeader(c: Context, bookmark: string): void {
  try {
    c.res.headers.set(D1_BOOKMARK_HEADER, bookmark);
  } catch {
    const headers = new Headers(c.res.headers);
    headers.set(D1_BOOKMARK_HEADER, bookmark);
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers,
    });
  }
}

export const d1SessionMiddleware: MiddlewareHandler<ServerEnv> = async (c, next) => {
  const baseDb = c.get("rawDb");
  const incomingBookmark =
    normalizeBookmark(c.req.header(D1_BOOKMARK_HEADER)) ??
    normalizeBookmark(getCookie(c, D1_BOOKMARK_COOKIE));

  let session: D1DatabaseSession | null = null;
  let scopedDb = baseDb;

  if (typeof baseDb.withSession === "function") {
    session = baseDb.withSession(incomingBookmark ?? "first-unconstrained");
    scopedDb = createSessionScopedD1(baseDb, session);
    c.set("rawDb", scopedDb);
  }
  c.set("db", createDb(scopedDb));

  await next();

  if (!session) return;

  let nextBookmark: string | null = null;
  try {
    nextBookmark = normalizeBookmark(session.getBookmark() ?? undefined);
  } catch {
    nextBookmark = null;
  }
  if (!nextBookmark) return;

  attachBookmarkHeader(c, nextBookmark);

  if (MUTATING_METHODS.has(c.req.method) && c.res.status < 500) {
    const isHttps = new URL(c.req.url).protocol === "https:";
    setCookie(c, D1_BOOKMARK_COOKIE, nextBookmark, {
      path: "/",
      httpOnly: true,
      secure: isHttps,
      sameSite: "Lax",
      maxAge: BOOKMARK_TTL_SECONDS,
    });
  }
};
