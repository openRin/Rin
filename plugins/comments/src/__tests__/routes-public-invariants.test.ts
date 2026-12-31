import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import "@openrin/blog-core/events";
import type { CommentDTO } from "@openrin/blog-core/contracts";
import { BLOG_SETTING_KEYS } from "@openrin/blog-core/contracts";
import type { UserDTO } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { SETTING_KEYS } from "@openrin/core";
import { createKernel } from "@openrin/plugin-kernel";
import type { TurnstileService } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { handleAppError } from "@openrin/server/errors";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import * as notificationsMod from "../server/comment-notifications.ts";
import * as hydrateMod from "../server/hydrate-comments.ts";
import { createPublicCommentsRoutes } from "../server/routes-public.ts";

const PAST_ISO = "2026-03-05T08:30:00.000Z";
const NOW_ISO = "2026-03-10T00:00:00.000Z";
const CACHE_CONTROL_PUBLIC = "public, max-age=15, s-maxage=60, stale-while-revalidate=300";
const TURNSTILE_SITE_KEY = "0x4AAAAAAATurnstileSiteKey";
const TURNSTILE_SECRET = "turnstile-secret-value";

const ADMIN_USER: UserDTO = {
  id: 1,
  username: "admin",
  displayName: "Admin",
  email: "admin@example.com",
  avatarUrl: null,
  role: "admin",
  status: "active",
  createdAt: NOW_ISO,
};

const MEMBER_USER: UserDTO = {
  id: 2,
  username: "member",
  displayName: "Member User",
  email: "member@example.com",
  avatarUrl: null,
  role: "member",
  status: "active",
  createdAt: NOW_ISO,
};

interface ErrorBody {
  error: {
    code: string;
    message: string;
    messageKey?: string;
    params?: { seconds?: number };
  };
}

interface TurnstileCall {
  pub: { enabled: boolean; siteKey: string };
  secret: string;
  token: string | undefined;
  remoteIp: string | undefined;
}

interface HarnessOptions {
  user?: UserDTO | null;
  commentsConfig?: Record<string, unknown>;
  entriesConfig?: Record<string, unknown>;
  i18nConfig?: Record<string, unknown>;
  withQueue?: boolean;
  withRateLimiter?: boolean;
  siteOrigin?: string;
  disableTurnstile?: boolean;
}

function createHarness(options: HarnessOptions = {}) {
  const sqlite = new Database(":memory:");
  sqlite.exec(
    readFileSync(resolve(import.meta.dir, "../../../../migrations/0000_init.sql"), "utf8"),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../../migrations/0002_entry_translation_order.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../../migrations/0011_entry_password.sql"),
      "utf8",
    ),
  );
  sqlite.exec(
    readFileSync(
      resolve(import.meta.dir, "../../../../migrations/0019_comment_images.sql"),
      "utf8",
    ),
  );

  sqlite
    .prepare(
      "INSERT INTO users (id, username, email, password_hash, display_name, role, status, created_at, updated_at) VALUES (1, 'admin', 'admin@example.com', 'x', 'Admin', 'admin', 'active', ?, ?), (2, 'member', 'member@example.com', 'x', 'Member User', 'member', 'active', ?, ?)",
    )
    .run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);

  const insertEntry = sqlite.prepare(
    "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (?, ?, 'post', ?, 1, 1, ?, ?, ?)",
  );
  insertEntry.run(1, "hello-world", "published", PAST_ISO, PAST_ISO, PAST_ISO);
  insertEntry.run(2, "draft-post", "draft", null, PAST_ISO, PAST_ISO);
  insertEntry.run(3, "future-post", "published", "2999-01-01T00:00:00.000Z", PAST_ISO, PAST_ISO);
  insertEntry.run(4, "other-post", "published", "2026-02-10T10:00:00.000Z", PAST_ISO, PAST_ISO);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, listed, author_id, password_hash, password_hint, published_at, created_at, updated_at) VALUES (5, 'locked-post', 'post', 'published', 1, 1, '$scrypt$secret', 'hint', ?, ?, ?)",
    )
    .run(PAST_ISO, PAST_ISO, PAST_ISO);

  const insertTr = sqlite.prepare(
    "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (?, ?, ?, '', '', '', ?, ?)",
  );
  insertTr.run(1, "en", "Hello World EN", 0, PAST_ISO);
  insertTr.run(1, "ja", "こんにちは世界", 1, PAST_ISO);
  insertTr.run(4, "en", "Other Post", 0, PAST_ISO);
  insertTr.run(5, "en", "Locked Post", 0, PAST_ISO);

  const setSetting = (key: string, rawJson: string) => {
    sqlite
      .query(
        "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
      )
      .run(key, rawJson, NOW_ISO);
  };
  setSetting(SETTING_KEYS.CACHE_EPOCH, "1");
  setSetting(
    BLOG_SETTING_KEYS.COMMENTS_CONFIG,
    JSON.stringify({ requireApproval: false, cooldownSeconds: 0, ...options.commentsConfig }),
  );
  setSetting(
    BLOG_SETTING_KEYS.ENTRIES_CONFIG,
    JSON.stringify({ postPermalinkFormat: "/post/:slug", ...options.entriesConfig }),
  );
  setSetting(
    SETTING_KEYS.I18N_CONFIG,
    JSON.stringify({ defaultLocale: "en", ...options.i18nConfig }),
  );
  setSetting(
    SETTING_KEYS.TURNSTILE_PUBLIC,
    JSON.stringify({ enabled: true, siteKey: TURNSTILE_SITE_KEY }),
  );
  setSetting(SETTING_KEYS.TURNSTILE_SECRET, JSON.stringify(TURNSTILE_SECRET));

  const baseD1 = createSqliteD1Mock(sqlite);
  const prepareCalls: string[] = [];
  const batchCalls: string[][] = [];
  const sqlByStmt = new WeakMap<object, string>();
  const d1 = {
    ...baseD1,
    prepare(sql: string) {
      prepareCalls.push(sql);
      const stmt = baseD1.prepare(sql);
      sqlByStmt.set(stmt as object, sql);
      return stmt;
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      batchCalls.push(statements.map((s) => sqlByStmt.get(s as object) ?? ""));
      return baseD1.batch<T>(statements);
    },
  } as unknown as D1Database;

  const host = { kernel: createKernel() };
  const turnstileCalls: TurnstileCall[] = [];
  const turnstile: TurnstileService = {
    verify: async () => {},
    verifyWithConfig: async (pub, secret, token, remoteIp) => {
      turnstileCalls.push({ pub, secret, token, remoteIp });
    },
  };

  const limitKeys: string[] = [];
  const rateLimitState = { denyCooldown: false };
  const rateLimiter = {
    limit: async ({ key }: { key: string }) => {
      limitKeys.push(key);
      if (rateLimitState.denyCooldown && key.startsWith("comments:cooldown:")) {
        return { success: false };
      }
      return { success: true };
    },
  };

  const root = new Router<ServerEnv>();
  root.onError(handleAppError);
  root.use("*", async (c, next) => {
    c.set("rawDb", d1);
    c.set("db", d1);
    c.set("pluginHost", host as never);
    if (options.user !== undefined && options.user !== null) c.set("user", options.user);
    await next();
  });
  const pub = createPublicCommentsRoutes(
    options.disableTurnstile ? () => undefined : () => turnstile,
  );
  pub.onError(handleAppError);
  root.route("/", pub);

  const buildEnv = () => {
    const env: Record<string, unknown> = { DB: d1 };
    if (options.withQueue) {
      env.TASK_QUEUE = { send: async () => ({}), sendBatch: async () => [] };
    }
    if (options.withRateLimiter) env.RATE_LIMITER = rateLimiter;
    if (options.siteOrigin !== undefined) env.SITE_ORIGIN = options.siteOrigin;
    return env;
  };

  const execCtx = {
    passThroughOnException() {},
  } as unknown as ExecutionContext;

  const fetchReq = (
    path: string,
    init?: RequestInit,
    reqOpts?: { cf?: Record<string, unknown> },
  ): Promise<Response> => {
    const req = new Request(`https://blog.example${path}`, init);
    if (reqOpts?.cf !== undefined) {
      Object.defineProperty(req, "cf", { value: reqOpts.cf, configurable: true });
    }
    return root.fetch(req, buildEnv() as never, execCtx);
  };

  const getComments = (query = "?entryId=1") => fetchReq(query);

  const postComment = (
    payload: unknown,
    reqOpts?: {
      ip?: string;
      referer?: string;
      headers?: Record<string, string>;
      country?: string;
      withCf?: boolean;
    },
  ) => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(reqOpts?.headers ?? {}),
    };
    if (reqOpts?.ip) headers["CF-Connecting-IP"] = reqOpts.ip;
    if (reqOpts?.referer) headers.Referer = reqOpts.referer;
    const req = new Request("https://blog.example/", {
      method: "POST",
      headers,
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    });
    if (reqOpts?.country !== undefined) {
      Object.defineProperty(req, "cf", { value: { country: reqOpts.country }, configurable: true });
    } else if (reqOpts?.withCf) {
      Object.defineProperty(req, "cf", { value: {}, configurable: true });
    }
    return root.fetch(req, buildEnv() as never, execCtx);
  };

  const insertCommentRow = (row: {
    id: number;
    entryId: number;
    status?: string;
    createdAt?: string;
    guestName?: string;
    guestEmail?: string;
    guestWebsite?: string;
    content?: string;
    userId?: number | null;
    parentId?: number | null;
  }) => {
    sqlite
      .query(
        "INSERT INTO comments (id, entry_id, user_id, parent_id, guest_name, guest_email, guest_website, content, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        row.id,
        row.entryId,
        row.userId ?? null,
        row.parentId ?? null,
        row.guestName ?? "Guest",
        row.guestEmail ?? "guest@example.com",
        row.guestWebsite ?? "",
        row.content ?? `Comment ${row.id}`,
        row.status ?? "approved",
        row.createdAt ?? NOW_ISO,
        row.createdAt ?? NOW_ISO,
      );
  };

  const getCacheEpoch = (): string | undefined => {
    const row = sqlite
      .query("SELECT value_json FROM site_settings WHERE key = ?")
      .get(SETTING_KEYS.CACHE_EPOCH) as { value_json?: string } | null;
    return row?.value_json;
  };

  const countComments = (): number =>
    (sqlite.query("SELECT COUNT(*) AS n FROM comments").get() as { n: number }).n;

  return {
    sqlite,
    d1,
    host,
    root,
    prepareCalls,
    batchCalls,
    turnstileCalls,
    limitKeys,
    rateLimitState,
    getComments,
    postComment,
    insertCommentRow,
    getCacheEpoch,
    countComments,
  };
}

const activeSpies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of activeSpies.splice(0)) spy.mockRestore();
});

function spyNotify() {
  const spy = spyOn(notificationsMod, "enqueuePublicCommentNotifications").mockResolvedValue(
    undefined,
  );
  activeSpies.push(spy);
  return spy;
}

function spyHydrate() {
  const spy = spyOn(hydrateMod, "hydrateCommentDtos");
  activeSpies.push(spy);
  return spy;
}

async function expectApiError(
  res: Response,
  status: number,
  keyOrMessage: string,
  code?: string,
): Promise<ErrorBody> {
  expect(res.status).toBe(status);
  const body = (await res.json()) as ErrorBody;
  expect(body.error.messageKey ?? body.error.message).toBe(keyOrMessage);
  if (code) expect(body.error.code).toBe(code);
  return body;
}

const VALID_GUEST_PAYLOAD = {
  entryId: 1,
  guestName: "Bob",
  guestEmail: "bob@example.com",
  content: "Nice post!",
};

describe("GET / public comments invariants", () => {
  test("rejects missing, zero, negative, and non-numeric entryId with 400 and 0 DB queries", async () => {
    const h = createHarness();
    const hydrateSpy = spyHydrate();
    const badQueries = [
      "",
      "?entryId=",
      "?entryId=0",
      "?entryId=-1",
      "?entryId=-42",
      "?entryId=abc",
      "?entryId=NaN",
      "?entryId=Infinity",
      "?entryId=%20",
    ];

    for (const q of badQueries) {
      const res = await h.getComments(q);
      await expectApiError(res, 400, "comments.validEntryIdRequired", "BAD_REQUEST");
    }

    expect(h.prepareCalls).toHaveLength(0);
    expect(h.batchCalls).toHaveLength(0);
    expect(hydrateSpy).not.toHaveBeenCalled();
  });

  test("runs a single 2-statement batch, returns only approved comments on viewable published entries ordered by created_at, id", async () => {
    const h = createHarness();
    const hydrateSpy = spyHydrate();

    h.insertCommentRow({
      id: 30,
      entryId: 1,
      createdAt: "2026-03-01T00:00:00.000Z",
      content: "third",
    });
    h.insertCommentRow({
      id: 10,
      entryId: 1,
      createdAt: "2026-03-01T00:00:00.000Z",
      content: "second-tie",
    });
    h.insertCommentRow({
      id: 20,
      entryId: 1,
      createdAt: "2026-02-01T00:00:00.000Z",
      content: "oldest",
    });
    h.insertCommentRow({ id: 40, entryId: 1, status: "pending", content: "pending-c" });
    h.insertCommentRow({ id: 50, entryId: 1, status: "rejected", content: "rejected-c" });
    h.insertCommentRow({ id: 60, entryId: 2, status: "approved", content: "draft-entry-c" });
    h.insertCommentRow({ id: 70, entryId: 3, status: "approved", content: "future-entry-c" });

    const res = await h.getComments("?entryId=1");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(CACHE_CONTROL_PUBLIC);
    const body = (await res.json()) as { items: CommentDTO[] };

    expect(body.items.map((i) => i.id)).toEqual([20, 10, 30]);
    expect(body.items.map((i) => i.content)).toEqual(["oldest", "second-tie", "third"]);
    for (const item of body.items) {
      expect(item.status).toBe("approved");
      expect(item.entryId).toBe(1);
    }
    const rawText = JSON.stringify(body);
    expect(rawText).not.toContain("pending-c");
    expect(rawText).not.toContain("rejected-c");
    expect(rawText).not.toContain("guest_email");

    expect(h.batchCalls).toHaveLength(1);
    expect(h.batchCalls[0]).toHaveLength(3);
    expect(h.batchCalls[0]?.[0]).toContain("FROM comments c INNER JOIN entries e");
    expect(h.batchCalls[0]?.[1]).toContain("FROM site_settings WHERE key = ?");
    expect(h.batchCalls[0]?.[2]).toContain("FROM comment_images ci");
    expect(h.prepareCalls).toHaveLength(3);

    expect(hydrateSpy).toHaveBeenCalledTimes(1);
    const call = hydrateSpy.mock.calls[0];
    expect(call?.[0]).toBe(h.host as never);
    expect(call?.[1]).toBe(h.d1 as never);
    expect(call?.[2]).toEqual({
      scope: "public",
      entryId: 1,
      items: body.items,
    });
  });

  test("returns empty items for draft or future entry ids while preserving cache header and hydrate args", async () => {
    const h = createHarness();
    const hydrateSpy = spyHydrate();
    h.insertCommentRow({ id: 61, entryId: 2, status: "approved", content: "draft-c" });
    h.insertCommentRow({ id: 62, entryId: 3, status: "approved", content: "future-c" });

    for (const entryId of [2, 3]) {
      h.batchCalls.length = 0;
      hydrateSpy.mockClear();
      const res = await h.getComments(`?entryId=${entryId}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe(CACHE_CONTROL_PUBLIC);
      const body = (await res.json()) as { items: CommentDTO[] };
      expect(body.items).toEqual([]);
      expect(h.batchCalls).toHaveLength(1);
      expect(h.batchCalls[0]).toHaveLength(3);
      expect(hydrateSpy).toHaveBeenCalledTimes(1);
      expect(hydrateSpy.mock.calls[0]?.[2]).toEqual({
        scope: "public",
        entryId,
        items: [],
      });
    }
  });

  test("denies password-protected entry comments and images publicly while serving normal published entries", async () => {
    const h = createHarness();
    const hydrateSpy = spyHydrate();
    const imgData = Buffer.from("png-bytes").toString("base64");
    h.insertCommentRow({
      id: 80,
      entryId: 1,
      status: "approved",
      guestName: "PublicUser",
      content: "public-entry-comment",
    });
    h.insertCommentRow({
      id: 81,
      entryId: 5,
      status: "approved",
      guestName: "SecretUser",
      content: "protected-entry-secret-comment",
    });
    const openImgId = "11111111-1111-4111-8111-111111111111";
    const lockedImgId = "22222222-2222-4222-8222-222222222222";
    const imgInsert = h.sqlite.prepare(
      "INSERT INTO comment_images (id, comment_id, entry_id, sort_order, mime_type, size_bytes, width, height, data_base64, created_at) VALUES (?, ?, ?, 0, 'image/png', 9, 1, 1, ?, ?)",
    );
    imgInsert.run(openImgId, 80, 1, imgData, NOW_ISO);
    imgInsert.run(lockedImgId, 81, 5, imgData, NOW_ISO);

    const lockedListRes = await h.getComments("?entryId=5");
    expect(lockedListRes.status).toBe(200);
    const lockedListBody = (await lockedListRes.json()) as { items: CommentDTO[] };
    expect(lockedListBody.items).toEqual([]);
    expect(JSON.stringify(lockedListBody)).not.toContain("protected-entry-secret-comment");
    expect(hydrateSpy).toHaveBeenCalledTimes(1);
    expect(hydrateSpy.mock.calls[0]?.[2]).toEqual({
      scope: "public",
      entryId: 5,
      items: [],
    });

    const lockedImgRes = await h.root.fetch(
      new Request(`https://blog.example/images/${lockedImgId}`),
      { DB: h.d1 } as never,
      { passThroughOnException() {} } as unknown as ExecutionContext,
    );
    await expectApiError(lockedImgRes, 404, "comments.notFound", "NOT_FOUND");

    const openListRes = await h.getComments("?entryId=1");
    expect(openListRes.status).toBe(200);
    const openListBody = (await openListRes.json()) as { items: CommentDTO[] };
    expect(openListBody.items).toHaveLength(1);
    expect(openListBody.items[0]?.content).toBe("public-entry-comment");
    expect(openListBody.items[0]?.images?.[0]?.id).toBe(openImgId);

    const openImgRes = await h.root.fetch(
      new Request(`https://blog.example/images/${openImgId}`),
      { DB: h.d1 } as never,
      { passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect(openImgRes.status).toBe(200);
  });
});

describe("POST / validation, before-create hook, and pre-read batch invariants", () => {
  test("invalid JSON or schema payloads return 400 comments.invalidPayload before touching D1", async () => {
    const h = createHarness();
    const invalidPayloads: unknown[] = [
      "not-json{",
      { ...VALID_GUEST_PAYLOAD, content: "" },
      { ...VALID_GUEST_PAYLOAD, content: "   " },
      { ...VALID_GUEST_PAYLOAD, content: undefined },
      { ...VALID_GUEST_PAYLOAD, entryId: 0 },
      { ...VALID_GUEST_PAYLOAD, entryId: -2 },
      { ...VALID_GUEST_PAYLOAD, entryId: 1.5 },
      { ...VALID_GUEST_PAYLOAD, entryId: "1" },
      { ...VALID_GUEST_PAYLOAD, entryId: undefined },
      { ...VALID_GUEST_PAYLOAD, parentId: 0 },
      { ...VALID_GUEST_PAYLOAD, guestName: "x".repeat(65) },
    ];

    for (const payload of invalidPayloads) {
      const res = await h.postComment(payload);
      await expectApiError(res, 400, "comments.invalidPayload", "VALIDATION_ERROR");
    }

    expect(h.prepareCalls).toHaveLength(0);
    expect(h.batchCalls).toHaveLength(0);
    expect(h.countComments()).toBe(0);
    expect(h.turnstileCalls).toHaveLength(0);
  });

  test("guest blank or whitespace guestName gets 400 guestNameRequired with 0 DB queries", async () => {
    const h = createHarness();
    for (const guestName of ["", "   ", "\t\n", undefined]) {
      const payload: Record<string, unknown> = { ...VALID_GUEST_PAYLOAD, guestName };
      if (guestName === undefined) delete payload.guestName;
      const res = await h.postComment(payload);
      await expectApiError(res, 400, "comments.guestNameRequired", "VALIDATION_ERROR");
    }
    expect(h.prepareCalls).toHaveLength(0);
    expect(h.batchCalls).toHaveLength(0);
    expect(h.countComments()).toBe(0);
  });

  test("logged-in user succeeds with empty guestName and persists user displayName, email, and id", async () => {
    const h = createHarness({ user: MEMBER_USER });
    const res = await h.postComment({
      entryId: 1,
      guestName: "",
      guestEmail: "override@example.com",
      content: "Logged in comment",
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { comment: CommentDTO };
    expect(body.comment.authorName).toBe("Member User");
    expect(body.comment.isRegisteredUser).toBe(true);

    const row = h.sqlite
      .query("SELECT user_id, guest_name, guest_email FROM comments WHERE id = ?")
      .get(body.comment.id) as { user_id: number; guest_name: string; guest_email: string };
    expect(row).toEqual({
      user_id: MEMBER_USER.id,
      guest_name: MEMBER_USER.displayName,
      guest_email: MEMBER_USER.email ?? "",
    });
  });

  test("comment:before-create reject returns 403 custom or default reason before touching D1 or Turnstile", async () => {
    for (const [decision, expectedMsg] of [
      [{ reject: true, reason: "Blocked by custom policy" }, "Blocked by custom policy"],
      [{ reject: true }, "Comment rejected by plugin"],
      [{ reject: true, reason: "" }, "Comment rejected by plugin"],
    ] as const) {
      const h = createHarness();
      h.host.kernel.events.on("comment:before-create", () => decision);
      const res = await h.postComment({ ...VALID_GUEST_PAYLOAD, turnstileToken: "tok" });
      const body = await expectApiError(res, 403, expectedMsg, "FORBIDDEN");
      expect(body.error.message).toBe(expectedMsg);
      expect(h.prepareCalls).toHaveLength(0);
      expect(h.batchCalls).toHaveLength(0);
      expect(h.turnstileCalls).toHaveLength(0);
      expect(h.countComments()).toBe(0);
    }
  });

  test("comment:before-create non-reject decision allows creation to proceed", async () => {
    const h = createHarness();
    let seenEntryId: number | undefined;
    h.host.kernel.events.on("comment:before-create", (payload) => {
      seenEntryId = payload.entryId;
      return { reject: false };
    });
    const res = await h.postComment(VALID_GUEST_PAYLOAD);
    expect(res.status).toBe(201);
    expect(seenEntryId).toBe(1);
  });

  test("pre-read runs in exactly 1 batch RTT of 3 statements without parentId (or null) and 4 with parentId", async () => {
    const h = createHarness();
    h.insertCommentRow({ id: 100, entryId: 1, status: "approved", content: "Parent comment" });

    const noParent = await h.postComment(VALID_GUEST_PAYLOAD);
    expect(noParent.status).toBe(201);
    expect(h.batchCalls).toHaveLength(2);
    expect(h.batchCalls[0]).toHaveLength(3);
    expect(h.batchCalls[0]?.[0]).toContain("FROM site_settings WHERE key IN");
    expect(h.batchCalls[0]?.[1]).toContain("FROM entries e WHERE e.id = ?");
    expect(h.batchCalls[0]?.[2]).toContain("FROM entry_translations WHERE entry_id = ?");
    expect(h.batchCalls[1]?.[0]).toContain("INSERT INTO");

    h.batchCalls.length = 0;
    h.prepareCalls.length = 0;
    const nullParent = await h.postComment({ ...VALID_GUEST_PAYLOAD, parentId: null });
    expect(nullParent.status).toBe(201);
    expect(h.batchCalls).toHaveLength(2);
    expect(h.batchCalls[0]).toHaveLength(3);

    h.batchCalls.length = 0;
    const withParent = await h.postComment({ ...VALID_GUEST_PAYLOAD, parentId: 100 });
    expect(withParent.status).toBe(201);
    const withBody = (await withParent.json()) as { comment: CommentDTO };
    expect(withBody.comment.parentId).toBe(100);
    expect(h.batchCalls).toHaveLength(2);
    expect(h.batchCalls[0]).toHaveLength(4);
    expect(h.batchCalls[0]?.[3]).toContain("FROM comments c LEFT JOIN users u");
  });

  test("nonexistent, draft, and future entries return 404 entries.publishedNotFound after pre-read", async () => {
    const h = createHarness();
    for (const entryId of [999, 2, 3]) {
      h.batchCalls.length = 0;
      const before = h.countComments();
      const res = await h.postComment({ ...VALID_GUEST_PAYLOAD, entryId });
      await expectApiError(res, 404, "entries.publishedNotFound", "NOT_FOUND");
      expect(h.batchCalls).toHaveLength(1);
      expect(h.batchCalls[0]).toHaveLength(3);
      expect(h.countComments()).toBe(before);
    }
  });

  test("POST / blocks guest and non-admin member comments on password-protected entries with 404 while allowing admin", async () => {
    const guestH = createHarness();
    guestH.insertCommentRow({
      id: 200,
      entryId: 5,
      status: "approved",
      content: "Existing locked",
    });
    const guestRes = await guestH.postComment({ ...VALID_GUEST_PAYLOAD, entryId: 5 });
    await expectApiError(guestRes, 404, "entries.publishedNotFound", "NOT_FOUND");
    const probeParentRes = await guestH.postComment({
      ...VALID_GUEST_PAYLOAD,
      entryId: 5,
      parentId: 200,
    });
    await expectApiError(probeParentRes, 404, "entries.publishedNotFound", "NOT_FOUND");
    expect(guestH.countComments()).toBe(1);

    const memberH = createHarness({ user: MEMBER_USER });
    const memberRes = await memberH.postComment({ entryId: 5, content: "Member attempt" });
    await expectApiError(memberRes, 404, "entries.publishedNotFound", "NOT_FOUND");
    expect(memberH.countComments()).toBe(0);

    const adminH = createHarness({ user: ADMIN_USER });
    const adminRes = await adminH.postComment({ entryId: 5, content: "Admin note on locked" });
    expect(adminRes.status).toBe(201);
    expect(adminH.countComments()).toBe(1);
  });

  test("nonexistent, pending, rejected, or different-entry parentId returns 400 invalidParent without insert", async () => {
    const h = createHarness();
    h.insertCommentRow({ id: 100, entryId: 1, status: "approved", content: "ok parent" });
    h.insertCommentRow({ id: 101, entryId: 1, status: "pending", content: "pending parent" });
    h.insertCommentRow({ id: 102, entryId: 1, status: "rejected", content: "rejected parent" });
    h.insertCommentRow({ id: 103, entryId: 4, status: "approved", content: "other entry parent" });

    for (const parentId of [999, 101, 102, 103]) {
      h.batchCalls.length = 0;
      const before = h.countComments();
      const res = await h.postComment({ ...VALID_GUEST_PAYLOAD, parentId });
      await expectApiError(res, 400, "comments.invalidParent", "BAD_REQUEST");
      expect(h.batchCalls).toHaveLength(1);
      expect(h.batchCalls[0]).toHaveLength(4);
      expect(h.countComments()).toBe(before);
    }
  });
});

describe("POST / Turnstile and cooldown invariants", () => {
  test("non-admin verifies Turnstile via verifyWithConfig with pub, secret, token, and CF-Connecting-IP", async () => {
    const h = createHarness();
    const res = await h.postComment(
      { ...VALID_GUEST_PAYLOAD, turnstileToken: "token-xyz" },
      { ip: "198.51.100.24" },
    );
    expect(res.status).toBe(201);
    expect(h.turnstileCalls).toHaveLength(1);
    expect(h.turnstileCalls[0]).toEqual({
      pub: { enabled: true, siteKey: TURNSTILE_SITE_KEY },
      secret: TURNSTILE_SECRET,
      token: "token-xyz",
      remoteIp: "198.51.100.24",
    });

    const resNoIp = await h.postComment({ ...VALID_GUEST_PAYLOAD, turnstileToken: "token-no-ip" });
    expect(resNoIp.status).toBe(201);
    expect(h.turnstileCalls).toHaveLength(2);
    expect(h.turnstileCalls[1]?.remoteIp).toBeUndefined();
    expect(h.turnstileCalls[1]?.token).toBe("token-no-ip");
  });

  test("admin bypasses Turnstile completely (0 verifyWithConfig calls)", async () => {
    const h = createHarness({ user: ADMIN_USER });
    const res = await h.postComment({ ...VALID_GUEST_PAYLOAD, turnstileToken: "tok-admin" });
    expect(res.status).toBe(201);
    expect(h.turnstileCalls).toHaveLength(0);
  });

  test("non-admin skips Turnstile cleanly when getTurnstile returns undefined", async () => {
    const h = createHarness({ disableTurnstile: true });
    const res = await h.postComment(VALID_GUEST_PAYLOAD);
    expect(res.status).toBe(201);
    expect(h.turnstileCalls).toHaveLength(0);
  });

  test("cooldownSeconds > 0 rate-limits guests by ip:<ip> with 429, Retry-After, and params.seconds", async () => {
    const h = createHarness({
      withRateLimiter: true,
      commentsConfig: { cooldownSeconds: 45 },
    });
    h.rateLimitState.denyCooldown = true;

    const res = await h.postComment(VALID_GUEST_PAYLOAD, { ip: "203.0.113.50" });
    const body = await expectApiError(res, 429, "comments.cooldownActive", "RATE_LIMITED");
    expect(res.headers.get("Retry-After")).toBe("45");
    expect(body.error.params?.seconds).toBe(45);
    expect(h.limitKeys).toContain("comments:cooldown:45:ip:203.0.113.50");
    expect(h.limitKeys).not.toContain("comments:cooldown:45:ip:anon");
    expect(h.countComments()).toBe(0);
  });

  test("cooldown uses user:<id> key for logged-in users and allows first request within window", async () => {
    const h = createHarness({
      user: MEMBER_USER,
      withRateLimiter: true,
      commentsConfig: { cooldownSeconds: 30 },
    });
    h.rateLimitState.denyCooldown = true;

    const blocked = await h.postComment(
      { entryId: 1, content: "User cooldown hit" },
      { ip: "203.0.113.60" },
    );
    await expectApiError(blocked, 429, "comments.cooldownActive", "RATE_LIMITED");
    expect(blocked.headers.get("Retry-After")).toBe("30");
    expect(h.limitKeys).toContain("comments:cooldown:30:user:2");
    expect(h.limitKeys.some((k) => k.startsWith("comments:cooldown:30:ip:"))).toBe(false);
    expect(h.countComments()).toBe(0);

    h.rateLimitState.denyCooldown = false;
    h.limitKeys.length = 0;
    const allowed = await h.postComment(
      { entryId: 1, content: "User cooldown allowed" },
      { ip: "203.0.113.60" },
    );
    expect(allowed.status).toBe(201);
    expect(h.limitKeys.filter((k) => k === "comments:cooldown:30:user:2")).toHaveLength(1);
  });

  test("admin bypasses cooldown and outer rate limiter even with cooldownSeconds > 0", async () => {
    const h = createHarness({
      user: ADMIN_USER,
      withRateLimiter: true,
      commentsConfig: { cooldownSeconds: 60 },
    });
    h.rateLimitState.denyCooldown = true;

    const res = await h.postComment({ entryId: 1, content: "Admin bypass cooldown" });
    expect(res.status).toBe(201);
    expect(h.limitKeys).toHaveLength(0);
  });

  test("cooldownSeconds = 0 bypasses cooldown for guests while outer rate limiter still applies", async () => {
    const h = createHarness({
      withRateLimiter: true,
      commentsConfig: { cooldownSeconds: 0 },
    });
    h.rateLimitState.denyCooldown = true;

    const res = await h.postComment(VALID_GUEST_PAYLOAD, { ip: "203.0.113.70" });
    expect(res.status).toBe(201);
    expect(h.limitKeys).not.toContain("comments:cooldown:0:ip:203.0.113.70");
    expect(h.limitKeys.some((k) => k.startsWith("comments:cooldown:"))).toBe(false);
  });
});

describe("POST / moderation, sanitization, notifications, and after-create zero-leak invariants", () => {
  test("requireApproval true sets guest/member pending without epoch bump and admin approved with epoch bump", async () => {
    const guestH = createHarness({ commentsConfig: { requireApproval: true } });
    const guestRes = await guestH.postComment(VALID_GUEST_PAYLOAD);
    expect(guestRes.status).toBe(201);
    const guestBody = (await guestRes.json()) as { comment: CommentDTO };
    expect(guestBody.comment.status).toBe("pending");
    expect(guestH.getCacheEpoch()).toBe("1");
    expect(guestH.batchCalls).toHaveLength(2);
    expect(guestH.batchCalls[1]).toHaveLength(1);

    const memberH = createHarness({
      user: MEMBER_USER,
      commentsConfig: { requireApproval: true },
    });
    const memberRes = await memberH.postComment({ entryId: 1, content: "Member note" });
    expect(memberRes.status).toBe(201);
    expect(((await memberRes.json()) as { comment: CommentDTO }).comment.status).toBe("pending");
    expect(memberH.getCacheEpoch()).toBe("1");

    const adminH = createHarness({ user: ADMIN_USER, commentsConfig: { requireApproval: true } });
    const adminRes = await adminH.postComment({ entryId: 1, content: "Admin approved note" });
    expect(adminRes.status).toBe(201);
    expect(((await adminRes.json()) as { comment: CommentDTO }).comment.status).toBe("approved");
    expect(adminH.getCacheEpoch()).toBe("2");
    expect(adminH.batchCalls[1]).toHaveLength(2);
  });

  test("requireApproval false approves guests and bumps cache epoch", async () => {
    const h = createHarness({ commentsConfig: { requireApproval: false } });
    const res = await h.postComment(VALID_GUEST_PAYLOAD);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { comment: CommentDTO }).comment.status).toBe("approved");
    expect(h.getCacheEpoch()).toBe("2");
  });

  test("sanitizes guestWebsite and trims guestName, guestEmail, and content in DTO and DB", async () => {
    const h = createHarness();
    const badUrlRes = await h.postComment({
      entryId: 1,
      guestName: "  Spaced Bob  ",
      guestEmail: "  bob@example.com  ",
      guestWebsite: "  javascript:alert(1)  ",
      content: "  Content with spaces  ",
    });
    expect(badUrlRes.status).toBe(201);
    const badDto = ((await badUrlRes.json()) as { comment: CommentDTO }).comment;
    expect(badDto.authorName).toBe("Spaced Bob");
    expect(badDto.authorWebsite).toBeNull();
    expect(badDto.content).toBe("Content with spaces");

    const row1 = h.sqlite
      .query("SELECT guest_name, guest_email, guest_website, content FROM comments WHERE id = ?")
      .get(badDto.id) as {
      guest_name: string;
      guest_email: string;
      guest_website: string;
      content: string;
    };
    expect(row1).toEqual({
      guest_name: "Spaced Bob",
      guest_email: "bob@example.com",
      guest_website: "",
      content: "Content with spaces",
    });

    const httpsRes = await h.postComment({
      entryId: 1,
      guestName: "Bob",
      guestEmail: "bob@example.com",
      guestWebsite: "  https://bob.example/site  ",
      content: "Valid website",
    });
    expect(httpsRes.status).toBe(201);
    const httpsDto = ((await httpsRes.json()) as { comment: CommentDTO }).comment;
    expect(httpsDto.authorWebsite).toBe("https://bob.example/site");
    const row2 = h.sqlite
      .query("SELECT guest_website FROM comments WHERE id = ?")
      .get(httpsDto.id) as { guest_website: string };
    expect(row2.guest_website).toBe("https://bob.example/site");
  });

  test("enqueuePublicCommentNotifications is called only when TASK_QUEUE is bound", async () => {
    const spy = spyNotify();

    const noQueue = createHarness({ withQueue: false });
    const res1 = await noQueue.postComment(VALID_GUEST_PAYLOAD);
    expect(res1.status).toBe(201);
    expect(spy).not.toHaveBeenCalled();

    const withQueue = createHarness({ withQueue: true });
    const res2 = await withQueue.postComment(VALID_GUEST_PAYLOAD);
    expect(res2.status).toBe(201);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toMatchObject({ TASK_QUEUE: expect.any(Object) });
  });

  test("notification input receives formatted entryPath, defaultLocale title fallback, siteOrigin, and parentRow", async () => {
    const spy = spyNotify();
    const h = createHarness({
      withQueue: true,
      siteOrigin: "https://canonical.example.org",
      entriesConfig: { postPermalinkFormat: "/post/:year/:month/:slug" },
      i18nConfig: { defaultLocale: "ja" },
    });
    h.insertCommentRow({
      id: 100,
      entryId: 1,
      status: "approved",
      guestName: "Parent Author",
      content: "Parent body",
    });

    const replyRes = await h.postComment({
      ...VALID_GUEST_PAYLOAD,
      parentId: 100,
      guestEmail: "  child@example.com  ",
    });
    expect(replyRes.status).toBe(201);
    expect(spy).toHaveBeenCalledTimes(1);
    const replyInput = spy.mock.calls[0]?.[1];
    expect(replyInput?.entryPath).toBe("/post/2026/03/hello-world");
    expect(replyInput?.entrySlug).toBe("hello-world");
    expect(replyInput?.entryTitle).toBe("こんにちは世界");
    expect(replyInput?.entryType).toBe("post");
    expect(replyInput?.siteOrigin).toBe("https://canonical.example.org");
    expect(replyInput?.parentRow).toMatchObject({
      id: 100,
      guest_name: "Parent Author",
      content: "Parent body",
    });
    expect(replyInput?.authorEmail).toBe("child@example.com");
    expect(replyInput?.authorUserId).toBeNull();
    expect(replyInput?.status).toBe("approved");

    const hFallback = createHarness({
      withQueue: true,
      i18nConfig: { defaultLocale: "fr" },
      entriesConfig: { postPermalinkFormat: "/post/:id" },
    });
    const rootRes = await hFallback.postComment(VALID_GUEST_PAYLOAD);
    expect(rootRes.status).toBe(201);
    expect(spy).toHaveBeenCalledTimes(2);
    const rootInput = spy.mock.calls[1]?.[1];
    expect(rootInput?.entryTitle).toBe("Hello World EN");
    expect(rootInput?.entryPath).toBe("/post/1");
    expect(rootInput?.parentRow).toBeNull();
    expect(rootInput?.siteOrigin).toBe("https://blog.example");
  });

  test("siteOrigin falls back to request URL origin when SITE_ORIGIN is unset or blank", async () => {
    const spy = spyNotify();
    const unsetH = createHarness({ withQueue: true });
    expect((await unsetH.postComment(VALID_GUEST_PAYLOAD)).status).toBe(201);
    expect(spy.mock.calls[0]?.[1].siteOrigin).toBe("https://blog.example");

    const blankH = createHarness({ withQueue: true, siteOrigin: "   " });
    expect((await blankH.postComment(VALID_GUEST_PAYLOAD)).status).toBe(201);
    expect(spy.mock.calls[1]?.[1].siteOrigin).toBe("https://blog.example");
  });

  test("comment:after-create receives normalized region, referer, source public, and authorName fallback", async () => {
    interface AfterPayload {
      entryId: number;
      commentId: number;
      status: string;
      authorName: string;
      pagePath: string;
      region: string;
      referer: string;
      siteOrigin: string;
      source: string;
    }
    const seen: AfterPayload[] = [];

    const hJp = createHarness({ siteOrigin: "https://site.example" });
    hJp.host.kernel.events.on("comment:after-create", (p) => {
      seen.push({
        entryId: p.entryId,
        commentId: p.commentId,
        status: p.status,
        authorName: p.authorName,
        pagePath: p.pagePath ?? "",
        region: p.region ?? "",
        referer: p.referer ?? "",
        siteOrigin: p.siteOrigin ?? "",
        source: p.source ?? "",
      });
    });
    const jpRes = await hJp.postComment(VALID_GUEST_PAYLOAD, {
      country: "jp",
      referer: "https://referrer.example/from",
      ip: "198.51.100.8",
    });
    expect(jpRes.status).toBe(201);
    const jpBody = (await jpRes.json()) as { comment: CommentDTO };
    expect(seen).toEqual([
      {
        entryId: 1,
        commentId: jpBody.comment.id,
        status: "approved",
        authorName: "Bob",
        pagePath: "/post/hello-world",
        region: "JP",
        referer: "https://referrer.example/from",
        siteOrigin: "https://site.example",
        source: "public",
      },
    ]);

    const hUnknown = createHarness();
    hUnknown.host.kernel.events.on("comment:after-create", (p) => {
      seen.push({
        entryId: p.entryId,
        commentId: p.commentId,
        status: p.status,
        authorName: p.authorName,
        pagePath: p.pagePath ?? "",
        region: p.region ?? "",
        referer: p.referer ?? "",
        siteOrigin: p.siteOrigin ?? "",
        source: p.source ?? "",
      });
    });
    for (const country of ["usa", "1a", "123", "   "]) {
      seen.length = 0;
      const r = await hUnknown.postComment(VALID_GUEST_PAYLOAD, { country });
      expect(r.status).toBe(201);
      expect(seen[0]?.region).toBe("unknown");
      expect(seen[0]?.referer).toBe("");
      expect(seen[0]?.source).toBe("public");
    }

    seen.length = 0;
    const noCfRes = await hUnknown.postComment(VALID_GUEST_PAYLOAD);
    expect(noCfRes.status).toBe(201);
    expect(seen[0]?.region).toBe("unknown");
    expect(seen[0]?.referer).toBe("");

    const blankCfRes = await hUnknown.postComment(VALID_GUEST_PAYLOAD, { withCf: true });
    expect(blankCfRes.status).toBe(201);
    expect(seen.at(-1)?.region).toBe("unknown");

    const hEmptyUserName = createHarness({
      user: { ...MEMBER_USER, displayName: "" },
    });
    hEmptyUserName.host.kernel.events.on("comment:after-create", (p) => {
      seen.push({ authorName: p.authorName } as AfterPayload);
    });
    const emptyNameRes = await hEmptyUserName.postComment({
      entryId: 1,
      guestName: "",
      content: "No display name user",
    });
    expect(emptyNameRes.status).toBe(201);
    expect(seen.at(-1)?.authorName).toBe("Guest");
  });

  test("throwing comment:after-create hooks (sync and async) are caught and logged without failing 201", async () => {
    const hSync = createHarness();
    hSync.host.kernel.events.on("comment:after-create", (p) => {
      if (p.comment) {
        p.comment.pluginMeta = { leakedBeforeThrow: true };
      }
      throw new Error("sync after-create boom");
    });
    const beforeSync = hSync.countComments();
    const resSync = await hSync.postComment(VALID_GUEST_PAYLOAD);
    expect(resSync.status).toBe(201);
    const syncBody = (await resSync.json()) as { comment: CommentDTO };
    expect(syncBody.comment.pluginMeta).toBeUndefined();
    expect(JSON.stringify(syncBody)).not.toContain("pluginMeta");
    expect(hSync.countComments()).toBe(beforeSync + 1);

    const hAsync = createHarness();
    hAsync.host.kernel.events.on("comment:after-create", async (p) => {
      if (p.comment) p.comment.pluginMeta = { asyncSecret: 1 };
      throw new Error("async after-create boom");
    });
    const resAsync = await hAsync.postComment(VALID_GUEST_PAYLOAD);
    expect(resAsync.status).toBe(201);
    const asyncBody = (await resAsync.json()) as { comment: CommentDTO };
    expect(asyncBody.comment.pluginMeta).toBeUndefined();
    expect(JSON.stringify(asyncBody)).not.toContain("asyncSecret");
  });

  test("ZERO-LEAK: dto.pluginMeta always stripped and dto.meta sanitized via sanitizeCommentMetaItems", async () => {
    const h = createHarness();
    h.host.kernel.events.on("comment:after-create", (p) => {
      if (!p.comment) return;
      p.comment.pluginMeta = { internalScore: 0.99, secretToken: "top-secret" };
      p.comment.meta = [
        { key: "geo", label: "  Tokyo  ", title: "  Japan  " },
        { key: "os", label: "macOS" },
        { key: "geo", label: "Tokyo" },
        { label: "   " },
        { key: "no-label", label: "" },
      ];
    });

    const res = await h.postComment(VALID_GUEST_PAYLOAD);
    expect(res.status).toBe(201);
    const rawText = await res.text();
    expect(rawText).not.toContain("pluginMeta");
    expect(rawText).not.toContain("internalScore");
    expect(rawText).not.toContain("top-secret");

    const body = JSON.parse(rawText) as { comment: CommentDTO };
    expect("pluginMeta" in body.comment).toBe(false);
    expect(body.comment.meta).toEqual([
      { label: "Tokyo", title: "Japan", key: "geo" },
      { label: "macOS", key: "os" },
    ]);
  });

  test("ZERO-LEAK: dto.meta is deleted when sanitizeCommentMetaItems yields an empty list", async () => {
    for (const badMeta of [[], [{ label: "   " }], [{ label: "" }]] as const) {
      const h = createHarness();
      h.host.kernel.events.on("comment:after-create", (p) => {
        if (!p.comment) return;
        p.comment.meta = badMeta.map((item) => ({ ...item }));
        p.comment.pluginMeta = { private: true };
      });
      const res = await h.postComment(VALID_GUEST_PAYLOAD);
      expect(res.status).toBe(201);
      const rawText = await res.text();
      expect(rawText).not.toContain("pluginMeta");
      expect(rawText).not.toContain('"meta"');
      const body = JSON.parse(rawText) as { comment: CommentDTO };
      expect("meta" in body.comment).toBe(false);
    }

    const untouchedH = createHarness();
    const untouchedRes = await untouchedH.postComment(VALID_GUEST_PAYLOAD);
    expect(untouchedRes.status).toBe(201);
    const untouchedBody = (await untouchedRes.json()) as { comment: CommentDTO };
    expect(untouchedBody.comment.meta).toBeUndefined();
    expect(untouchedBody.comment.pluginMeta).toBeUndefined();
  });

  test("GET /v1/comments returns empty items when comments table is missing", async () => {
    const h = createHarness();
    h.sqlite.exec("DROP TABLE comments;");
    const res = await h.getComments("?entryId=1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
  });
});
