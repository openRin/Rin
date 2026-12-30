import * as blog from "@openrin/blog-core";
import * as contracts from "@openrin/blog-core/contracts";
import type { InferOutput, RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import * as v from "@openrin/contracts/validate";
import { DEFAULT_I18N_SETTINGS, isMissingTableError, SETTING_KEYS } from "@openrin/core";
import { prepSql, sql } from "@openrin/db";
import type { PluginRuntimeContext, TurnstileService } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { skipD1Bookmark } from "@openrin/server/d1-session";
import { AppError, validationErrorResponse } from "@openrin/server/errors";
import { checkRateLimit, rateLimit } from "@openrin/server/rate-limit";
import { safeJsonParse } from "@openrin/server/utils";
import {
  buildCommentImageResponse,
  COMMENT_IMAGE_RATE_LIMIT,
  COMMENT_IMAGE_RATE_WINDOW_SEC,
  type CommentImageMetaRow,
  checkCommentImagesStorageQuota,
  groupCommentImageRows,
  insertCommentImages,
  isValidCommentImageId,
  MAX_COMMENT_POST_BODY_BYTES,
  PUBLIC_COMMENT_IMAGE_CACHE_CONTROL,
  parseAndValidateCommentImages,
  readBoundedJsonBody,
} from "./comment-images.ts";
import * as notifications from "./comment-notifications.ts";
import * as write from "./comment-write-helpers.ts";
import { resolveCommentAvatar } from "./gravatar.ts";
import { hydrateCommentDtos } from "./hydrate-comments.ts";
import { mapPublicCommentRow, type PublicCommentRow, sanitizeUrl } from "./mappers.ts";
import { parseCommentsConfigJson } from "./settings.ts";

const { COMMENTS_CONFIG, ENTRIES_CONFIG } = contracts.BLOG_SETTING_KEYS;
const { TURNSTILE_PUBLIC, TURNSTILE_SECRET, I18N_CONFIG } = SETTING_KEYS;
const readKeys = [TURNSTILE_PUBLIC, TURNSTILE_SECRET, COMMENTS_CONFIG, ENTRIES_CONFIG, I18N_CONFIG];
type CommentInput = InferOutput<typeof contracts.CreateCommentSchema>;
type Entry = blog.EntryPermalinkInput & { type: string };

const rows = <Row>(result?: D1Result<unknown>) => (result?.results ?? []) as Row[];

function settingsLookup(result?: D1Result<unknown>) {
  const settings = rows<{ key: string; value_json: string }>(result);
  const values = new Map(settings.map(({ key, value_json }) => [key, value_json]));
  const read = <Value>(key: string, fallback: Value) => safeJsonParse(values.get(key), fallback);
  return { read, commentsCfg: parseCommentsConfigJson(values.get(COMMENTS_CONFIG)) };
}

async function preRead(
  db: D1Database,
  { entryId, parentId }: CommentInput,
  filterPassword: boolean,
) {
  const buildEntrySql = (withPasswordFilter: boolean) =>
    `SELECT e.id, e.slug, e.type, e.published_at AS publishedAt, e.updated_at AS updatedAt
    FROM entries e WHERE e.id = ? AND ${blog.PUBLIC_ENTRY_VIEWABLE_SQL}${withPasswordFilter ? " AND e.password_hash IS NULL" : ""} LIMIT 1`;
  const titlesSql = sql`SELECT locale, title FROM entry_translations WHERE entry_id = ${entryId}
    ORDER BY sort_order ASC, id ASC`;
  const runBatch = (withPasswordFilter: boolean) => {
    const statements = [
      prepSql(db, sql`SELECT key, value_json FROM site_settings WHERE key IN ${sql.in(readKeys)}`),
      db.prepare(buildEntrySql(withPasswordFilter)).bind(entryId),
      prepSql(db, titlesSql),
    ];
    if (parentId != null) {
      const parent = sql`SELECT c.id, c.guest_name, c.guest_email, c.user_id, c.content,
        u.display_name AS user_display_name, u.email AS parent_user_email, u.role AS parent_user_role
        FROM comments c LEFT JOIN users u ON c.user_id = u.id
        WHERE c.id = ${parentId} AND c.entry_id = ${entryId} AND c.status = 'approved' LIMIT 1`;
      statements.push(prepSql(db, parent));
    }
    return db.batch(statements);
  };
  let batchResults: D1Result<unknown>[];
  try {
    batchResults = await runBatch(filterPassword);
  } catch (err) {
    if (!filterPassword || !blog.isMissingPasswordColumnError(err)) throw err;
    batchResults = await runBatch(false);
  }
  const [settings, entries, titles, parents] = batchResults;
  return {
    ...settingsLookup(settings),
    entry: rows<Entry>(entries)[0],
    translations: rows<{ locale: string; title: string }>(titles),
    parentRow: rows<notifications.PublicCommentParentRow>(parents)[0] ?? null,
  };
}

export function createPublicCommentsRoutes(
  getTurnstile?: () => TurnstileService | undefined,
  emit?: PluginRuntimeContext["emit"],
) {
  const app = new Router<ServerEnv>();

  app.get("/images/:id", async (c) => {
    const id = c.req.param("id") ?? "";
    if (!isValidCommentImageId(id)) throw new AppError("NOT_FOUND", 404, "comments.notFound");
    const db = c.get("rawDb");
    const buildSql = (withPasswordFilter: boolean) =>
      `SELECT ci.mime_type, ci.data_base64 FROM comment_images ci
      INNER JOIN comments c ON c.id = ci.comment_id INNER JOIN entries e ON e.id = ci.entry_id
      WHERE ci.id = ? AND c.status = 'approved' AND ${blog.PUBLIC_ENTRY_VIEWABLE_SQL}${withPasswordFilter ? " AND e.password_hash IS NULL" : ""} LIMIT 1`;
    let row: { mime_type: string; data_base64: string } | null;
    try {
      try {
        row = await db
          .prepare(buildSql(true))
          .bind(id)
          .first<{ mime_type: string; data_base64: string }>();
      } catch (err) {
        if (!blog.isMissingPasswordColumnError(err)) throw err;
        row = await db
          .prepare(buildSql(false))
          .bind(id)
          .first<{ mime_type: string; data_base64: string }>();
      }
    } catch (err) {
      if (isMissingTableError(err)) throw new AppError("NOT_FOUND", 404, "comments.notFound");
      throw err;
    }
    if (!row) throw new AppError("NOT_FOUND", 404, "comments.notFound");
    return buildCommentImageResponse(
      row.mime_type,
      row.data_base64,
      PUBLIC_COMMENT_IMAGE_CACHE_CONTROL,
    );
  });

  app.get("/", async (c) => {
    const entryId = Number.parseInt(c.req.query("entryId") ?? "", 10);
    if (!Number.isFinite(entryId) || entryId < 1) {
      throw new AppError("BAD_REQUEST", 400, "comments.validEntryIdRequired");
    }
    const db = c.get("rawDb");
    const runBatch = async (withPasswordFilter: boolean) => {
      const passwordFilter = withPasswordFilter ? " AND e.password_hash IS NULL" : "";
      const listSql = `SELECT c.*, u.display_name AS user_display_name, u.avatar_url AS user_avatar
        FROM comments c INNER JOIN entries e ON e.id = c.entry_id LEFT JOIN users u ON c.user_id = u.id
        WHERE c.entry_id = ? AND c.status = 'approved' AND ${blog.PUBLIC_ENTRY_VIEWABLE_SQL}${passwordFilter}
        ORDER BY c.created_at ASC, c.id ASC`;
      const imagesSql = `SELECT ci.id, ci.comment_id, ci.sort_order, ci.mime_type, ci.size_bytes, ci.width, ci.height
        FROM comment_images ci INNER JOIN comments c ON c.id = ci.comment_id
        INNER JOIN entries e ON e.id = c.entry_id
        WHERE c.entry_id = ? AND c.status = 'approved' AND ${blog.PUBLIC_ENTRY_VIEWABLE_SQL}${passwordFilter}
        ORDER BY ci.comment_id ASC, ci.sort_order ASC, ci.id ASC`;
      const cfgStmt = prepSql(
        db,
        sql`SELECT value_json FROM site_settings WHERE key = ${COMMENTS_CONFIG} LIMIT 1`,
      );
      try {
        return await db.batch([
          db.prepare(listSql).bind(entryId),
          cfgStmt,
          db.prepare(imagesSql).bind(entryId),
        ]);
      } catch (imgErr) {
        if (!isMissingTableError(imgErr) || !/comment_images/i.test(String(imgErr))) throw imgErr;
        return await db.batch([db.prepare(listSql).bind(entryId), cfgStmt]);
      }
    };
    try {
      let batchResults: D1Result<unknown>[];
      try {
        batchResults = await runBatch(true);
      } catch (err) {
        if (!blog.isMissingPasswordColumnError(err)) throw err;
        batchResults = await runBatch(false);
      }
      const [comments, config, images] = batchResults;
      const cfg = parseCommentsConfigJson(rows<{ value_json: string }>(config)[0]?.value_json);
      const items = rows<PublicCommentRow>(comments).map((row) => mapPublicCommentRow(row, cfg));
      const imageRows = rows<CommentImageMetaRow>(images);
      if (imageRows.length > 0) {
        const imagesByComment = groupCommentImageRows(imageRows, "public");
        for (const item of items) {
          const imgs = imagesByComment.get(item.id);
          if (imgs?.length) item.images = imgs;
        }
      }
      await hydrateCommentDtos(c.get("pluginHost"), db, { scope: "public", entryId, items });
      c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
      return c.json({ items });
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
      c.header("Cache-Control", "public, max-age=15, s-maxage=60, stale-while-revalidate=300");
      return c.json({ items: [] });
    }
  });

  app.post(
    "/",
    rateLimit({ scope: "comments:create", limit: 20, windowSec: 60, skipAdmin: true }),
    async (c, next) => {
      let rawBody: unknown;
      try {
        rawBody = await readBoundedJsonBody(c.req.raw, MAX_COMMENT_POST_BODY_BYTES);
      } catch (err) {
        if (err instanceof AppError) throw err;
        return validationErrorResponse(c, "comments.invalidPayload", [
          { message: "Invalid JSON body" },
        ]);
      }
      const parsed = v.safeParse(contracts.CreateCommentSchema, rawBody);
      if (!parsed.success) {
        return validationErrorResponse(c, "comments.invalidPayload", parsed.issues);
      }
      c._valid.json = parsed.output;
      await next();
    },
    async (c) => {
      const input = c.req.valid<CommentInput>("json");
      const { entryId, parentId, content, guestName, guestEmail } = input;
      const user = c.get("user");
      const isAdmin = user?.role === "admin";
      if (!user && !guestName.trim()) {
        throw new AppError("VALIDATION_ERROR", 400, "comments.guestNameRequired");
      }

      const request = blog.buildEventRequestContext(c.req.raw);
      const events = c.get("pluginHost")?.kernel.events;
      const draft = { entryId, content, guestName, guestEmail, request };
      const decision = await events?.bail("comment:before-create", draft);
      if (decision && typeof decision === "object" && "reject" in decision && decision.reject) {
        const { reason } = decision as { reason?: string };
        throw AppError.raw("FORBIDDEN", 403, reason || "Comment rejected by plugin");
      }

      const rawImages = input.images ?? [];
      const db = c.get("db");
      const { entry, translations, parentRow, read, commentsCfg } = await preRead(
        db,
        input,
        !isAdmin,
      );
      if (rawImages.length > 0 && !commentsCfg.imagesEnabled) {
        throw new AppError("FORBIDDEN", 403, "comments.imagesDisabled");
      }
      if (!isAdmin) {
        await getTurnstile?.()?.verifyWithConfig(
          read(TURNSTILE_PUBLIC, { enabled: false, siteKey: "" }),
          read(TURNSTILE_SECRET, ""),
          input.turnstileToken,
          c.req.header("CF-Connecting-IP"),
        );
      }
      if (!entry) throw new AppError("NOT_FOUND", 404, "entries.publishedNotFound");
      if (parentId != null && !parentRow) {
        throw new AppError("BAD_REQUEST", 400, "comments.invalidParent");
      }

      if (!isAdmin && rawImages.length > 0) {
        const rateKey = user ? `user:${user.id}` : `ip:${request.ip}`;
        const { allowed, retryAfterSec: seconds } = await checkRateLimit(c.env, {
          scope: "comments:image-create",
          key: rateKey,
          limit: COMMENT_IMAGE_RATE_LIMIT,
          windowSec: COMMENT_IMAGE_RATE_WINDOW_SEC,
        });
        if (!allowed) {
          c.header("Retry-After", String(seconds));
          const params = { seconds };
          throw new AppError("RATE_LIMITED", 429, "comments.imageRateLimited", { params });
        }
      }

      const { defaultLocale } = read(I18N_CONFIG, DEFAULT_I18N_SETTINGS);
      const locale = defaultLocale || DEFAULT_I18N_SETTINGS.defaultLocale;
      const { cooldownSeconds, requireApproval } = commentsCfg;
      if (!isAdmin && cooldownSeconds > 0) {
        const { allowed, retryAfterSec: seconds } = await checkRateLimit(c.env, {
          scope: `comments:cooldown:${cooldownSeconds}`,
          key: user ? `user:${user.id}` : `ip:${request.ip}`,
          limit: 1,
          windowSec: cooldownSeconds,
        });
        if (!allowed) {
          c.header("Retry-After", String(seconds));
          const params = { seconds };
          throw new AppError("RATE_LIMITED", 429, "comments.cooldownActive", { params });
        }
      }

      const parsedImages =
        rawImages.length > 0
          ? parseAndValidateCommentImages(
              rawImages,
              commentsCfg.imageMaxCount,
              commentsCfg.imageMaxSizeKb,
            )
          : [];
      const rawDb = c.get("rawDb");
      if (parsedImages.length > 0) {
        const incomingBytes = parsedImages.reduce((sum, img) => sum + img.sizeBytes, 0);
        await checkCommentImagesStorageQuota(rawDb, incomingBytes);
      }

      const needsApproval =
        !isAdmin &&
        (requireApproval ||
          (parsedImages.length > 0 && commentsCfg.imagesRequireApproval !== false));
      const status = needsApproval ? "pending" : "approved";
      if (status === "pending") {
        skipD1Bookmark(c);
      }
      const author = user ?? { id: null, displayName: guestName.trim(), email: guestEmail.trim() };
      const now = new Date().toISOString();
      const { inserted: row } = await write.insertCommentRow({
        db,
        rawDb,
        emit,
        bumpEpoch: status === "approved",
        row: {
          entry_id: entryId,
          user_id: author.id,
          parent_id: parentId,
          guest_name: author.displayName,
          guest_email: author.email ?? "",
          guest_website: sanitizeUrl(input.guestWebsite) ?? "",
          content: content.trim(),
          status,
          created_at: now,
          updated_at: now,
        },
      });
      let createdImages: contracts.CommentImageDTO[] = [];
      if (parsedImages.length > 0) {
        try {
          createdImages = await insertCommentImages(rawDb, row.id, entryId, parsedImages, now);
        } catch (err) {
          await rawDb
            .prepare("DELETE FROM comments WHERE id = ?")
            .bind(row.id)
            .run()
            .catch((rollbackErr) => {
              console.error(
                "[comments] failed to roll back comment after image error:",
                rollbackErr,
              );
            });
          await rawDb
            .prepare("DELETE FROM media_references WHERE ref_kind = 'comment' AND ref_id = ?")
            .bind(row.id)
            .run()
            .catch((refErr) => {
              if (!isMissingTableError(refErr)) {
                console.error("[comments] failed to clean media refs on rollback:", refErr);
              }
            });
          throw err;
        }
      }
      const avatar = resolveCommentAvatar(user?.avatarUrl, row.guest_email, commentsCfg);
      const dto = write.buildCreatedCommentDto(row, row.guest_name, avatar, Boolean(user));
      if (createdImages.length > 0) dto.images = createdImages;
      const entries = read(ENTRIES_CONFIG, contracts.DEFAULT_ENTRIES_CONFIG);
      const pagePath = blog.buildEntryPath(entry, entries.postPermalinkFormat);
      const siteOrigin = write.resolveSiteOrigin(c.env.SITE_ORIGIN, c.req.url);
      if (resolveTaskQueue(c.env)) {
        const comment = { dto, status, isAdmin, parentRow, commentsCfg, siteOrigin } as const;
        await notifications.enqueuePublicCommentNotifications(c.env, {
          ...comment,
          authorEmail: author.email ?? "",
          authorUserId: author.id,
          entrySlug: entry.slug,
          entryPath: pagePath,
          entryTitle: write.pickEntryTitle(translations, locale, entry.slug),
          entryType: entry.type,
        });
      }

      async function afterCreate() {
        const country = (request.cf?.country ?? "").trim().toUpperCase();
        try {
          await events?.parallel("comment:after-create", {
            db: rawDb as unknown as RinD1Database,
            env: c.env as unknown as Record<string, unknown>,
            entryId,
            commentId: dto.id,
            status: dto.status,
            authorName: dto.authorName || "Guest",
            pagePath,
            ip: request.ip,
            region: /^[A-Z]{2}$/.test(country) ? country : "unknown",
            referer: request.headers.referer ?? "",
            siteOrigin,
            request,
            comment: dto,
            source: "public",
          });
        } catch (err) {
          console.error("[comments] comment:after-create hook error:", err);
        }
        delete dto.pluginMeta;
        if (dto.meta === undefined) return;
        dto.meta = blog.sanitizeCommentMetaItems(dto.meta);
        if (!dto.meta.length) delete dto.meta;
      }
      await afterCreate();
      return c.json({ comment: dto }, 201);
    },
  );
  return app;
}
