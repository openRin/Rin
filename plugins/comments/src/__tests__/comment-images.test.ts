import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import "@openrin/blog-core/events";
import { BLOG_SETTING_KEYS, type CommentDTO } from "@openrin/blog-core/contracts";
import { registerBlogPermissions } from "@openrin/blog-core/rbac";
import type { UserDTO } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { SETTING_KEYS } from "@openrin/core";
import { renderNode } from "@openrin/jsx";
import { createKernel } from "@openrin/plugin-kernel";
import type { TurnstileService } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { D1_SKIP_BOOKMARK_HEADER } from "@openrin/server/d1-session";
import { AppError, handleAppError } from "@openrin/server/errors";
import { createSqliteD1Mock } from "../../../../tests/server/d1-mock.ts";
import { registerCommentsServerErrors } from "../i18n/server-errors.ts";
import { createCommentImagePicker } from "../island/comment-images.ts";
import { COMMENT_IMAGES_TABLE_PROVENANCE } from "../provenance.ts";
import {
  COMMENT_IMAGE_RATE_LIMIT,
  COMMENT_IMAGE_RATE_WINDOW_SEC,
  MAX_COMMENT_IMAGES_TOTAL_BYTES,
  MAX_COMMENT_POST_BODY_BYTES,
  PUBLIC_COMMENT_IMAGE_CACHE_CONTROL,
  parseAndValidateCommentImages,
} from "../server/comment-images.ts";
import { createAdminCommentsRoutes } from "../server/routes-admin.ts";
import { createPublicCommentsRoutes } from "../server/routes-public.ts";
import {
  commentsSettingsSection,
  DEFAULT_COMMENT_IMAGE_MAX_COUNT,
  DEFAULT_COMMENT_IMAGE_MAX_SIZE_KB,
  DEFAULT_COMMENTS_CONFIG,
  normalizeCommentsConfig,
} from "../server/settings.ts";
import { CommentThread } from "../ssr/CommentThread.tsx";

registerBlogPermissions();
registerCommentsServerErrors();

const NOW_ISO = "2026-03-10T00:00:00.000Z";
const PAST_ISO = "2026-03-05T08:30:00.000Z";

// Minimal valid 1x1 PNG bytes
const TINY_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);
const TINY_PNG_DATA_URL = `data:image/png;base64,${Buffer.from(TINY_PNG_BYTES).toString("base64")}`;
const FAKE_PNG_HTML_DATA_URL = `data:image/png;base64,${Buffer.from("<html><script>alert(1)</script></html>").toString("base64")}`;
const SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>").toString("base64")}`;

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

let nextTestIpOctet = 10;
function createHarness(
  opts: {
    user?: UserDTO | null;
    commentsConfig?: Record<string, unknown>;
    withImagesTable?: boolean;
    withRateLimiter?: boolean;
    rateLimiter?: { limit(input: { key: string }): Promise<{ success: boolean }> };
    turnstileVerify?: TurnstileService["verifyWithConfig"];
  } = {},
) {
  const defaultIp = `203.0.113.${nextTestIpOctet++}`;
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
  if (opts.withImagesTable !== false) {
    sqlite.exec(
      readFileSync(
        resolve(import.meta.dir, "../../../../migrations/0019_comment_images.sql"),
        "utf8",
      ),
    );
  }
  sqlite
    .prepare(
      "INSERT INTO users (id, username, email, password_hash, display_name, role, status, created_at, updated_at) VALUES (1, 'admin', 'admin@example.com', 'x', 'Admin', 'admin', 'active', ?, ?)",
    )
    .run(NOW_ISO, NOW_ISO);
  sqlite
    .prepare(
      "INSERT INTO entries (id, slug, type, status, listed, author_id, published_at, created_at, updated_at) VALUES (1, 'hello', 'post', 'published', 1, 1, ?, ?, ?)",
    )
    .run(PAST_ISO, PAST_ISO, PAST_ISO);
  sqlite
    .prepare(
      "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (1, 'en', 'Hello', '', '', '', 0, ?)",
    )
    .run(PAST_ISO);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
    )
    .run(SETTING_KEYS.CACHE_EPOCH, "1", NOW_ISO);
  sqlite
    .prepare(
      "INSERT INTO site_settings (key, value_json, is_public, updated_at) VALUES (?, ?, 0, ?)",
    )
    .run(
      BLOG_SETTING_KEYS.COMMENTS_CONFIG,
      JSON.stringify({ requireApproval: false, cooldownSeconds: 0, ...opts.commentsConfig }),
      NOW_ISO,
    );

  const db = createSqliteD1Mock(sqlite);
  const kernel = createKernel();
  let currentUser: UserDTO | null = opts.user ?? null;

  const root = new Router<ServerEnv>();
  root.onError(handleAppError);
  root.use("*", async (c, next) => {
    c.set("db", db);
    c.set("rawDb", db);
    c.set("pluginHost", { kernel } as never);
    if (currentUser) c.set("user", currentUser);
    await next();
  });

  const turnstile: TurnstileService = {
    async verify() {},
    verifyWithConfig: opts.turnstileVerify ?? (async () => {}),
  };
  root.route(
    "/v1/comments",
    createPublicCommentsRoutes(() => turnstile),
  );
  root.route("/v1/admin/comments", createAdminCommentsRoutes());

  const env = {
    DB: db,
    SITE_ORIGIN: "https://blog.example.com",
    ...(opts.rateLimiter
      ? { RATE_LIMITER: opts.rateLimiter }
      : opts.withRateLimiter === false
        ? {}
        : {
            RATE_LIMITER: {
              async limit() {
                return { success: true };
              },
            },
          }),
  } as unknown as ServerEnv["Bindings"];

  async function req(path: string, init?: RequestInit, ip = defaultIp) {
    const headers = new Headers(init?.headers);
    if (!headers.has("CF-Connecting-IP")) headers.set("CF-Connecting-IP", ip);
    if (init?.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    return root.request(`https://blog.example.com${path}`, { ...init, headers }, env);
  }

  return {
    sqlite,
    req,
    setUser(user: UserDTO | null) {
      currentUser = user;
    },
  };
}

describe("comment images settings defaults", () => {
  test("disabled by default with safe anti-abuse defaults and clamping", () => {
    expect(DEFAULT_COMMENTS_CONFIG.imagesEnabled).toBe(false);
    expect(DEFAULT_COMMENTS_CONFIG.imagesRequireApproval).toBe(true);
    expect(DEFAULT_COMMENTS_CONFIG.imageMaxCount).toBe(DEFAULT_COMMENT_IMAGE_MAX_COUNT);
    expect(DEFAULT_COMMENTS_CONFIG.imageMaxSizeKb).toBe(DEFAULT_COMMENT_IMAGE_MAX_SIZE_KB);

    expect(
      normalizeCommentsConfig({
        imagesEnabled: true,
        imageMaxCount: 99,
        imageMaxSizeKb: 4096,
        imagesRequireApproval: false,
      }),
    ).toMatchObject({
      imagesEnabled: true,
      imageMaxCount: 4,
      imageMaxSizeKb: 512,
      imagesRequireApproval: false,
    });

    expect(
      normalizeCommentsConfig({
        imageMaxCount: 0,
        imageMaxSizeKb: 1,
      }),
    ).toMatchObject({
      imagesEnabled: false,
      imageMaxCount: 1,
      imageMaxSizeKb: 32,
      imagesRequireApproval: true,
    });
  });
});

describe("comment images API & anti-abuse guards", () => {
  test("rejects image attachments with 403 when disabled (default)", async () => {
    const h = createHarness({ commentsConfig: { imagesEnabled: false } });
    const res = await h.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 1,
        guestName: "Alice",
        content: "Hi",
        images: [{ dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 }],
      }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { messageKey?: string } };
    expect(body.error.messageKey).toBe("comments.imagesDisabled");
  });

  test("rejects oversized Content-Length before parsing JSON with 413", async () => {
    const h = createHarness({ commentsConfig: { imagesEnabled: true } });
    const res = await h.req("/v1/comments", {
      method: "POST",
      headers: { "Content-Length": String(MAX_COMMENT_POST_BODY_BYTES + 1) },
      body: JSON.stringify({ entryId: 1, guestName: "Alice", content: "Hi" }),
    });
    expect(res.status).toBe(413);
  });

  test("rejects SVG, MIME-spoofed payloads, count overflow, and oversized image bytes", async () => {
    const h = createHarness({
      commentsConfig: { imagesEnabled: true, imageMaxCount: 1, imageMaxSizeKb: 32 },
    });
    const post = (images: Array<{ dataUrl: string }>) =>
      h.req("/v1/comments", {
        method: "POST",
        body: JSON.stringify({ entryId: 1, guestName: "Alice", content: "Test", images }),
      });

    expect((await post([{ dataUrl: SVG_DATA_URL }])).status).toBe(400);
    expect((await post([{ dataUrl: FAKE_PNG_HTML_DATA_URL }])).status).toBe(400);
    expect(
      (await post([{ dataUrl: TINY_PNG_DATA_URL }, { dataUrl: TINY_PNG_DATA_URL }])).status,
    ).toBe(400);

    const bigPng = new Uint8Array(33 * 1024);
    bigPng.set(TINY_PNG_BYTES.subarray(0, 16), 0);
    const bigDataUrl = `data:image/png;base64,${Buffer.from(bigPng).toString("base64")}`;
    const bigRes = await post([{ dataUrl: bigDataUrl }]);
    expect(bigRes.status).toBe(400);
    const bigBody = (await bigRes.json()) as { error: { messageKey?: string } };
    expect(bigBody.error.messageKey).toBe("comments.imageSizeExceeded");
  });

  test("enforces imagesRequireApproval for guests, hides pending images publicly, allows admin preview, and cleans up on delete", async () => {
    const h = createHarness({
      commentsConfig: {
        imagesEnabled: true,
        imagesRequireApproval: true,
        requireApproval: false,
      },
    });
    const createRes = await h.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 1,
        guestName: "Alice",
        content: "With photo",
        images: [{ dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 }],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { comment: CommentDTO };
    expect(created.comment.status).toBe("pending");
    expect(created.comment.images).toHaveLength(1);
    const imgId = created.comment.images![0]!.id;
    expect(created.comment.images![0]!.url).toBe(`/api/v1/comments/images/${imgId}`);

    // Public list omits pending comment; public image returns 404
    const pubImgPending = await h.req(`/v1/comments/images/${imgId}`);
    expect(pubImgPending.status).toBe(404);

    // Unauthenticated admin image route rejected
    expect((await h.req(`/v1/admin/comments/images/${imgId}`)).status).toBe(401);

    // Admin can preview pending image with private, no-store and security headers
    h.setUser(ADMIN_USER);
    const adminImgRes = await h.req(`/v1/admin/comments/images/${imgId}`);
    expect(adminImgRes.status).toBe(200);
    expect(adminImgRes.headers.get("Content-Type")).toBe("image/png");
    expect(adminImgRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(adminImgRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(adminImgRes.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
    expect(adminImgRes.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");

    // Admin list returns admin preview URLs
    const adminList = (await (await h.req("/v1/admin/comments")).json()) as { items: CommentDTO[] };
    expect(adminList.items[0]?.images?.[0]?.url).toBe(`/api/v1/admin/comments/images/${imgId}`);

    // Approve comment -> public image endpoint now serves immutable PNG
    const approveRes = await h.req(`/v1/admin/comments/${created.comment.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "approved" }),
    });
    expect(approveRes.status).toBe(200);

    h.setUser(null);
    const pubImgApproved = await h.req(`/v1/comments/images/${imgId}`);
    expect(pubImgApproved.status).toBe(200);
    expect(pubImgApproved.headers.get("Cache-Control")).toBe(PUBLIC_COMMENT_IMAGE_CACHE_CONTROL);
    expect(pubImgApproved.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await pubImgApproved.arrayBuffer())).toEqual(TINY_PNG_BYTES);

    // Public list includes metadata only (no base64)
    const pubList = (await (await h.req("/v1/comments?entryId=1")).json()) as {
      items: CommentDTO[];
    };
    expect(pubList.items[0]?.images?.[0]?.id).toBe(imgId);
    expect(JSON.stringify(pubList)).not.toContain("data_base64");
    expect(JSON.stringify(pubList)).not.toContain("data:image/png");

    // Single delete removes image row
    h.setUser(ADMIN_USER);
    const delRes = await h.req(`/v1/admin/comments/${created.comment.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    const remaining = h.sqlite.query("SELECT COUNT(*) AS cnt FROM comment_images").get() as {
      cnt: number;
    };
    expect(remaining.cnt).toBe(0);
  });

  test("hides approved comment images on password-protected entries from public API while preserving admin preview", async () => {
    const h = createHarness({
      user: ADMIN_USER,
      commentsConfig: {
        imagesEnabled: true,
        imagesRequireApproval: false,
        requireApproval: false,
      },
    });
    h.sqlite
      .prepare(
        "INSERT INTO entries (id, slug, type, status, listed, author_id, password_hash, password_hint, published_at, created_at, updated_at) VALUES (2, 'locked', 'post', 'published', 1, 1, '$scrypt$hash', 'hint', ?, ?, ?)",
      )
      .run(PAST_ISO, PAST_ISO, PAST_ISO);
    h.sqlite
      .prepare(
        "INSERT INTO entry_translations (entry_id, locale, title, summary, content_md, rendered_html, sort_order, updated_at) VALUES (2, 'en', 'Locked', '', '', '', 0, ?)",
      )
      .run(PAST_ISO);

    const createRes = await h.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 2,
        guestName: "Admin",
        content: "Private comment photo",
        images: [{ dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 }],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { comment: CommentDTO };
    expect(created.comment.status).toBe("approved");
    const imgId = created.comment.images![0]!.id;

    // Admin preview still works
    expect((await h.req(`/v1/admin/comments/images/${imgId}`)).status).toBe(200);

    // Public endpoints must hide both comment list and image attachment
    h.setUser(null);
    const pubImgRes = await h.req(`/v1/comments/images/${imgId}`);
    expect(pubImgRes.status).toBe(404);
    const pubListRes = await h.req("/v1/comments?entryId=2");
    expect(pubListRes.status).toBe(200);
    expect(await pubListRes.json()).toEqual({ items: [] });
  });

  test("admins bypass imagesRequireApproval and batch delete cleans up comment_images", async () => {
    const h = createHarness({
      user: ADMIN_USER,
      commentsConfig: { imagesEnabled: true, imagesRequireApproval: true },
    });
    const res = await h.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 1,
        content: "Admin photo",
        images: [{ dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 }],
      }),
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { comment: CommentDTO };
    expect(created.comment.status).toBe("approved");

    const batchRes = await h.req("/v1/admin/comments/batch", {
      method: "POST",
      body: JSON.stringify({ ids: [created.comment.id], action: "delete" }),
    });
    expect(batchRes.status).toBe(200);
    const remaining = h.sqlite.query("SELECT COUNT(*) AS cnt FROM comment_images").get() as {
      cnt: number;
    };
    expect(remaining.cnt).toBe(0);
  });

  test("enforces Cloudflare RATE_LIMITER binding for image comments and reports binding status in toAdmin", async () => {
    const counts = new Map<string, number>();
    const h = createHarness({
      commentsConfig: { imagesEnabled: true, imagesRequireApproval: false },
      rateLimiter: {
        async limit({ key }) {
          const next = (counts.get(key) ?? 0) + 1;
          counts.set(key, next);
          return {
            success: !key.startsWith("comments:image-create:") || next <= COMMENT_IMAGE_RATE_LIMIT,
          };
        },
      },
    });
    const ip = "198.51.100.77";
    for (let i = 0; i < COMMENT_IMAGE_RATE_LIMIT; i += 1) {
      const okRes = await h.req(
        "/v1/comments",
        {
          method: "POST",
          body: JSON.stringify({
            entryId: 1,
            guestName: "Spammer",
            content: `msg ${i}`,
            images: [{ dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 }],
          }),
        },
        ip,
      );
      expect(okRes.status).toBe(201);
    }
    const blockedRes = await h.req(
      "/v1/comments",
      {
        method: "POST",
        body: JSON.stringify({
          entryId: 1,
          guestName: "Spammer",
          content: "one too many",
          images: [{ dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 }],
        }),
      },
      ip,
    );
    expect(blockedRes.status).toBe(429);
    expect(COMMENT_IMAGE_RATE_WINDOW_SEC).toBe(60);
    expect(blockedRes.headers.get("Retry-After")).toBe("60");

    // Unbound RATE_LIMITER passes through without in-memory state (and exposes rateLimiterBound=false in admin)
    const unbound = createHarness({
      withRateLimiter: false,
      commentsConfig: { imagesEnabled: true, imagesRequireApproval: false },
    });
    const unboundRes = await unbound.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 1,
        guestName: "Guest",
        content: "No limiter binding",
        images: [{ dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 }],
      }),
    });
    expect(unboundRes.status).toBe(201);

    expect(commentsSettingsSection.read({ byKey: new Map(), env: {} })).toMatchObject({
      rateLimiterBound: false,
      rateLimiterBindingName: null,
    });
    expect(
      commentsSettingsSection.read({
        byKey: new Map(),
        env: {
          RATE_LIMITER: {
            async limit() {
              return { success: true };
            },
          },
        },
      }),
    ).toMatchObject({
      rateLimiterBound: true,
      rateLimiterBindingName: "RATE_LIMITER",
    });
  });

  test("enforces 50 MB global storage quota and handles missing table cleanly", async () => {
    const h = createHarness({ commentsConfig: { imagesEnabled: true } });
    h.sqlite
      .prepare(
        "INSERT INTO comments (id, entry_id, guest_name, content, status, created_at, updated_at) VALUES (99, 1, 'Seed', 'Seed', 'approved', ?, ?)",
      )
      .run(NOW_ISO, NOW_ISO);
    h.sqlite
      .prepare(
        "INSERT INTO comment_images (id, comment_id, entry_id, sort_order, mime_type, size_bytes, width, height, data_base64, created_at) VALUES ('00000000-0000-0000-0000-000000000099', 99, 1, 0, 'image/png', ?, 1, 1, 'AAAA', ?)",
      )
      .run(MAX_COMMENT_IMAGES_TOTAL_BYTES, NOW_ISO);

    const quotaRes = await h.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 1,
        guestName: "Alice",
        content: "Over quota",
        images: [{ dataUrl: TINY_PNG_DATA_URL }],
      }),
    });
    expect(quotaRes.status).toBe(503);
    const quotaBody = (await quotaRes.json()) as { error: { messageKey?: string } };
    expect(quotaBody.error.messageKey).toBe("comments.imageStorageQuotaExceeded");

    // Unmigrated database gracefully serves comments list without failing, returns 503 on image write
    const noTable = createHarness({
      withImagesTable: false,
      commentsConfig: { imagesEnabled: true },
    });
    expect((await noTable.req("/v1/comments?entryId=1")).status).toBe(200);
    expect(
      (await noTable.req("/v1/comments/images/00000000-0000-0000-0000-000000000001")).status,
    ).toBe(404);
    const migRes = await noTable.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 1,
        guestName: "Alice",
        content: "Need migration",
        images: [{ dataUrl: TINY_PNG_DATA_URL }],
      }),
    });
    expect(migRes.status).toBe(503);
    const migBody = (await migRes.json()) as { error: { messageKey?: string } };
    expect(migBody.error.messageKey).toBe("comments.imageMigrationRequired");
  });

  test("SSR CommentThread renders lazy lightbox image gallery when images are attached", () => {
    const comment: CommentDTO = {
      id: 1,
      entryId: 1,
      parentId: null,
      authorName: "Alice",
      authorAvatar: null,
      authorWebsite: null,
      isRegisteredUser: false,
      content: "Look at this",
      status: "approved",
      createdAt: NOW_ISO,
      images: [
        {
          id: "00000000-0000-0000-0000-000000000001",
          url: "/api/v1/comments/images/00000000-0000-0000-0000-000000000001",
          mimeType: "image/png",
          sizeBytes: 1200,
          width: 400,
          height: 300,
        },
      ],
    };
    const html = renderNode(
      CommentThread({
        comment,
        byId: new Map([[1, comment]]),
        childrenByParent: new Map(),
        depth: 0,
        t: (key) => key,
        visitedIds: new Set(),
      }),
    );
    expect(html).toContain("data-rin-comment-images");
    expect(html).toContain("data-rin-lightbox-group");
    expect(html).toContain('class="rin-comment-image-btn"');
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="comments.imageAlt"');
    expect(html).toContain("data-rin-lightbox-target");
    expect(html).toContain('loading="lazy"');
    expect(html).toContain("/api/v1/comments/images/00000000-0000-0000-0000-000000000001");
  });

  test("rejects chunked oversized body, non-canonical base64 padding, NaN limits, and purges images on reject", async () => {
    // 1. Provenance rule ignores comment_images so pending writes never trigger global rebuilds
    expect(COMMENT_IMAGES_TABLE_PROVENANCE).toMatchObject({
      table: "comment_images",
      ignore: true,
      privateFallback: true,
    });

    // 2. Non-canonical base64 padding bit rejected (char 'h' before '==' has non-zero low bits)
    const nonCanonical = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUh==";
    expect(() =>
      parseAndValidateCommentImages([{ dataUrl: nonCanonical, width: 1, height: 1 }]),
    ).toThrow();

    // 3. NaN maxCount/maxSizeKb safely fall back to defaults instead of disabling guards
    expect(() =>
      parseAndValidateCommentImages(
        [
          { dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 },
          { dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 },
          { dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 },
        ],
        Number.NaN,
        Number.NaN,
      ),
    ).toThrow();

    // 4. Streaming body limit catches oversized request even without Content-Length header
    const h = createHarness({ commentsConfig: { imagesEnabled: true } });
    const hugeBody = JSON.stringify({
      entryId: 1,
      guestName: "Alice",
      content: "x".repeat(MAX_COMMENT_POST_BODY_BYTES + 128),
    });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(hugeBody));
        controller.close();
      },
    });
    const chunkedRes = await h.req("/v1/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stream,
    });
    expect(chunkedRes.status).toBe(413);

    // 5. Rejecting a comment (single PATCH or batch reject) purges its comment_images rows
    const createRes = await h.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 1,
        guestName: "Alice",
        content: "Will reject",
        images: [{ dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 }],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { comment: CommentDTO };
    h.setUser(ADMIN_USER);
    const rejRes = await h.req(`/v1/admin/comments/${created.comment.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "rejected" }),
    });
    expect(rejRes.status).toBe(200);
    const countAfterReject = h.sqlite
      .query("SELECT COUNT(*) AS cnt FROM comment_images WHERE comment_id = ?")
      .get(created.comment.id) as { cnt: number };
    expect(countAfterReject.cnt).toBe(0);

    const create2 = await h.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 1,
        content: "Will batch reject",
        images: [{ dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 }],
      }),
    });
    const created2 = (await create2.json()) as { comment: CommentDTO };
    const batchRej = await h.req("/v1/admin/comments/batch", {
      method: "POST",
      body: JSON.stringify({ ids: [created2.comment.id], action: "reject" }),
    });
    expect(batchRej.status).toBe(200);
    const countAfterBatchReject = h.sqlite
      .query("SELECT COUNT(*) AS cnt FROM comment_images WHERE comment_id = ?")
      .get(created2.comment.id) as { cnt: number };
    expect(countAfterBatchReject.cnt).toBe(0);
  });

  test("does not consume image rate-limit bucket on disabled images, Turnstile failure, or missing entry", async () => {
    const imageLimitKeys: string[] = [];
    const rateLimiter = {
      async limit({ key }: { key: string }) {
        if (key.startsWith("comments:image-create:")) imageLimitKeys.push(key);
        return { success: true };
      },
    };
    const imgPayload = {
      guestName: "Alice",
      content: "Image test",
      images: [{ dataUrl: TINY_PNG_DATA_URL, width: 1, height: 1 }],
    };

    // 1. imagesEnabled = false -> 403 before rate-limit consumption
    const disabled = createHarness({
      commentsConfig: { imagesEnabled: false },
      rateLimiter,
    });
    const disabledRes = await disabled.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({ ...imgPayload, entryId: 1 }),
    });
    expect(disabledRes.status).toBe(403);
    expect(imageLimitKeys).toHaveLength(0);

    // 2. Turnstile rejection -> 403 before rate-limit consumption
    const badTurnstile = createHarness({
      commentsConfig: { imagesEnabled: true },
      rateLimiter,
      turnstileVerify: async () => {
        throw AppError.raw("FORBIDDEN", 403, "Turnstile verification failed");
      },
    });
    const turnstileRes = await badTurnstile.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({ ...imgPayload, entryId: 1 }),
    });
    expect(turnstileRes.status).toBe(403);
    expect(imageLimitKeys).toHaveLength(0);

    // 3. Non-existent entry -> 404 before rate-limit consumption
    const missingEntry = createHarness({
      commentsConfig: { imagesEnabled: true },
      rateLimiter,
    });
    const missingRes = await missingEntry.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({ ...imgPayload, entryId: 9999 }),
    });
    expect(missingRes.status).toBe(404);
    expect(imageLimitKeys).toHaveLength(0);

    // 4. Valid request consumes exactly one bucket hit
    const validRes = await missingEntry.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({ ...imgPayload, entryId: 1 }),
    });
    expect(validRes.status).toBe(201);
    expect(imageLimitKeys).toHaveLength(1);
  });

  test("sets X-Rin-Skip-D1-Bookmark only when newly created public comment is pending", async () => {
    const pendingHarness = createHarness({
      commentsConfig: { requireApproval: true },
    });
    const pendingRes = await pendingHarness.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 1,
        guestName: "Guest",
        content: "Awaiting moderation",
      }),
    });
    expect(pendingRes.status).toBe(201);
    expect(pendingRes.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBe("1");

    const approvedHarness = createHarness({
      commentsConfig: { requireApproval: false },
    });
    const approvedRes = await approvedHarness.req("/v1/comments", {
      method: "POST",
      body: JSON.stringify({
        entryId: 1,
        guestName: "Guest",
        content: "Immediately visible",
      }),
    });
    expect(approvedRes.status).toBe(201);
    expect(approvedRes.headers.get(D1_SKIP_BOOKMARK_HEADER)).toBeNull();
  });

  test("reduced-motion media query covers comment image and upload controls, and island resolves button triggers", () => {
    const styles = readFileSync(resolve(import.meta.dir, "../styles.less"), "utf8");
    const reducedMotionMatch = styles.match(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/,
    );
    expect(reducedMotionMatch).not.toBeNull();
    const block = reducedMotionMatch?.[1] ?? "";
    expect(block).toContain(".rin-comment-image");
    expect(block).toContain(".rin-comment-image-btn");
    expect(block).toContain(".rin-comment-upload-btn");

    const islandDomSrc = readFileSync(resolve(import.meta.dir, "../island/island-dom.ts"), "utf8");
    expect(islandDomSrc).toContain('class: "rin-comment-image-btn"');
    const islandSrc = readFileSync(resolve(import.meta.dir, "../island.ts"), "utf8");
    expect(islandSrc).toContain("button.rin-comment-image-btn");
  });

  test("image picker discards stale in-flight compression results after clear() or restore()", async () => {
    const prevDocument = globalThis.document;
    const prevCreateImageBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
    const prevFileReader = globalThis.FileReader;
    const prevNode = globalThis.Node;

    class FakeEl {
      tagName: string;
      className = "";
      hidden = false;
      disabled = false;
      value = "";
      textContent = "";
      type = "";
      accept = "";
      multiple = false;
      files: File[] | null = null;
      children: unknown[] = [];
      dataset: Record<string, string> = {};
      attributes = new Map<string, string>();
      private listeners = new Map<string, Array<(ev: unknown) => void>>();
      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      setAttribute(name: string, val: string) {
        this.attributes.set(name, val);
      }
      append(...nodes: unknown[]) {
        this.children.push(...nodes);
      }
      replaceChildren(...nodes: unknown[]) {
        this.children = nodes;
      }
      querySelectorAll() {
        return [];
      }
      focus() {}
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      emit(type: string, ev: unknown = {}) {
        for (const fn of this.listeners.get(type) ?? []) fn(ev);
      }
    }

    const createdInputs: FakeEl[] = [];
    const decodeWaiters: Array<() => void> = [];

    (globalThis as { Node?: unknown }).Node = FakeEl;
    (globalThis as { document?: unknown }).document = {
      createElement: (tag: string) => {
        const node = new FakeEl(tag);
        if (tag === "input") createdInputs.push(node);
        return node;
      },
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    };
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () =>
      await new Promise<{ width: number; height: number; close(): void }>((resolveBitmap) => {
        decodeWaiters.push(() => resolveBitmap({ width: 1, height: 1, close() {} }));
      });
    (globalThis as { FileReader?: unknown }).FileReader = class {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.result = TINY_PNG_DATA_URL;
        this.onload?.();
      }
    };

    try {
      const editor = new FakeEl("textarea") as unknown as HTMLTextAreaElement;
      const picker = createCommentImagePicker({
        editor,
        maxCount: 2,
        maxSizeKb: 200,
        t: (key) => key,
      });
      const fileInput = createdInputs[0]!;
      const file = new File([TINY_PNG_BYTES], "tiny.png", { type: "image/png" });

      // Start compression, then clear before it resolves
      fileInput.files = [file];
      fileInput.emit("change");
      expect(picker.isProcessing()).toBe(true);
      expect(decodeWaiters).toHaveLength(1);

      picker.clear();
      expect(picker.isProcessing()).toBe(false);
      decodeWaiters[0]?.();
      await new Promise((r) => setTimeout(r, 15));
      expect(picker.getPayload()).toHaveLength(0);

      // Start compression, then restore a different draft before it resolves
      fileInput.files = [file];
      fileInput.emit("change");
      expect(picker.isProcessing()).toBe(true);
      expect(decodeWaiters).toHaveLength(2);

      picker.restore([{ dataUrl: TINY_PNG_DATA_URL, sizeBytes: 68, width: 1, height: 1 }]);
      expect(picker.isProcessing()).toBe(false);
      decodeWaiters[1]!();
      await new Promise((r) => setTimeout(r, 15));
      expect(picker.getPayload()).toHaveLength(1);
    } finally {
      globalThis.document = prevDocument;
      (globalThis as { createImageBitmap?: unknown }).createImageBitmap = prevCreateImageBitmap;
      globalThis.FileReader = prevFileReader;
      globalThis.Node = prevNode;
    }
  });
});
