import { vValidator } from "@hono/valibot-validator";
import {
  type AdminCommentDTO,
  COMMENT_STATUSES,
  type CommentDTO,
  type CommentStatus,
  CreateCommentSchema,
  ModerateCommentSchema,
} from "@rin/contracts";
import {
  bumpCacheEpoch,
  dispatchWebhook,
  parseCacheEpochFromBatchResult,
  prepareCacheEpochBumpStatement,
  readSetting,
  SETTING_KEYS,
} from "@rin/core";
import { comments, entries, users } from "@rin/db";
import { and, asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { ServerEnv } from "../env.ts";
import { AppError, validationErrorResponse } from "../errors.ts";
import { requirePermission } from "../middleware/auth.ts";
import { requireFeature } from "../middleware/feature.ts";
import { enqueueOrRunTask, type WaitUntilContext } from "../runtime.ts";
import { verifyTurnstileIfEnabled } from "../turnstile.ts";
import type { StoredCommentsConfig, StoredWebhookConfig } from "./admin-settings.ts";

function sanitizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function createPublicCommentsRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requireFeature("comments"));

  app.get("/", async (c) => {
    const entryId = Number.parseInt(c.req.query("entryId") ?? "", 10);
    if (!Number.isFinite(entryId) || entryId < 1) {
      throw new AppError("BAD_REQUEST", 400, "comments.validEntryIdRequired");
    }

    const db = c.get("db");
    const rows = await db
      .select({
        comment: comments,
        userDisplayName: users.displayName,
        userAvatar: users.avatarUrl,
      })
      .from(comments)
      .leftJoin(users, eq(comments.userId, users.id))
      .where(and(eq(comments.entryId, entryId), eq(comments.status, "approved")))
      .orderBy(asc(comments.createdAt), asc(comments.id));

    const items: CommentDTO[] = rows.map((r) => ({
      id: r.comment.id,
      entryId: r.comment.entryId,
      parentId: r.comment.parentId,
      authorName: r.userDisplayName ?? (r.comment.guestName || "Guest"),
      authorAvatar: r.userAvatar ?? null,
      authorWebsite: r.comment.guestWebsite || null,
      isRegisteredUser: Boolean(r.comment.userId),
      content: r.comment.content,
      status: r.comment.status,
      createdAt: r.comment.createdAt,
    }));

    return c.json({ items });
  });

  app.post(
    "/",
    vValidator("json", CreateCommentSchema, (result, c) => {
      if (!result.success) {
        return validationErrorResponse(c, "comments.invalidPayload", result.issues);
      }
    }),
    async (c) => {
      const db = c.get("db");
      const input = c.req.valid("json");
      const user = c.get("user");

      await verifyTurnstileIfEnabled(
        db,
        input.turnstileToken,
        c.req.header("CF-Connecting-IP") ?? undefined,
        user?.role === "admin",
      );

      const entryRows = await db
        .select({ id: entries.id, slug: entries.slug, status: entries.status })
        .from(entries)
        .where(eq(entries.id, input.entryId))
        .limit(1);
      const entry = entryRows[0];
      if (entry?.status !== "published") {
        throw new AppError("NOT_FOUND", 404, "entries.publishedNotFound");
      }

      if (input.parentId !== null && input.parentId !== undefined) {
        const parentRows = await db
          .select({ id: comments.id, entryId: comments.entryId })
          .from(comments)
          .where(and(eq(comments.id, input.parentId), eq(comments.entryId, input.entryId)))
          .limit(1);
        if (!parentRows[0]) {
          throw new AppError("BAD_REQUEST", 400, "comments.invalidParent");
        }
      }

      if (!user && !input.guestName.trim()) {
        throw new AppError("VALIDATION_ERROR", 400, "comments.guestNameRequired");
      }

      const commentsCfg = await readSetting<StoredCommentsConfig>(
        db,
        SETTING_KEYS.COMMENTS_CONFIG,
        {
          requireApproval: false,
        },
      );

      const status: CommentStatus =
        commentsCfg.requireApproval && user?.role !== "admin" ? "pending" : "approved";
      const safeWebsite = sanitizeUrl(input.guestWebsite) ?? "";
      const nowIso = new Date().toISOString();

      const inserted = await db
        .insert(comments)
        .values({
          entryId: input.entryId,
          userId: user ? user.id : null,
          parentId: input.parentId ?? null,
          guestName: user ? user.displayName : input.guestName.trim(),
          guestEmail: user ? (user.email ?? "") : input.guestEmail.trim(),
          guestWebsite: safeWebsite,
          content: input.content.trim(),
          status,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new AppError("INTERNAL_ERROR", 500, "comments.saveFailed");
      }

      const dto: CommentDTO = {
        id: row.id,
        entryId: row.entryId,
        parentId: row.parentId,
        authorName: user ? user.displayName : row.guestName,
        authorAvatar: user?.avatarUrl ?? null,
        authorWebsite: row.guestWebsite || null,
        isRegisteredUser: Boolean(user),
        content: row.content,
        status: row.status,
        createdAt: row.createdAt,
      };

      const webhookCfg = await readSetting<StoredWebhookConfig>(db, SETTING_KEYS.WEBHOOK_CONFIG, {
        url: "",
        secret: "",
      });
      if (webhookCfg.url) {
        let execCtx: WaitUntilContext | undefined;
        try {
          execCtx = c.executionCtx;
        } catch {
          execCtx = undefined;
        }
        await enqueueOrRunTask(
          c.env,
          execCtx,
          {
            type: "webhook",
            data: {
              event: "comment.created",
              payload: { comment: dto, entrySlug: entry.slug },
            },
          },
          async (task) => {
            await dispatchWebhook(
              webhookCfg,
              String(task.data.event ?? "comment.created"),
              (task.data.payload as Record<string, unknown>) ?? {},
            );
          },
        );
      }

      if (status === "approved") {
        await bumpCacheEpoch(db);
      }

      return c.json({ comment: dto }, 201);
    },
  );

  return app;
}

export function createAdminCommentsRoutes() {
  const app = new Hono<ServerEnv>();
  app.use("*", requirePermission("comments:moderate"));
  app.use("*", requireFeature("comments"));

  app.get("/", async (c) => {
    const rawDb = c.get("rawDb");
    const statusParam = c.req.query("status");
    const validStatus = COMMENT_STATUSES.includes(statusParam as CommentStatus)
      ? (statusParam as CommentStatus)
      : null;

    const whereClause = validStatus ? "WHERE c.status = ?" : "";
    const sql =
      "SELECT c.id, c.entry_id, e.slug AS entry_slug, " +
      "COALESCE((SELECT t.title FROM entry_translations t WHERE t.entry_id = c.entry_id ORDER BY t.sort_order ASC, t.id ASC LIMIT 1), e.slug) AS entry_title, " +
      "c.parent_id, c.user_id, u.display_name AS user_display_name, u.avatar_url AS user_avatar, " +
      "c.guest_name, c.guest_email, c.guest_website, c.content, c.status, c.created_at " +
      "FROM comments c " +
      "INNER JOIN entries e ON c.entry_id = e.id " +
      "LEFT JOIN users u ON c.user_id = u.id " +
      `${whereClause} ` +
      "ORDER BY c.created_at DESC, c.id DESC " +
      "LIMIT 200";

    interface AdminCommentRow {
      id: number;
      entry_id: number;
      entry_slug: string;
      entry_title: string;
      parent_id: number | null;
      user_id: number | null;
      user_display_name: string | null;
      user_avatar: string | null;
      guest_name: string;
      guest_email: string;
      guest_website: string;
      content: string;
      status: CommentStatus;
      created_at: string;
    }

    const stmt = validStatus ? rawDb.prepare(sql).bind(validStatus) : rawDb.prepare(sql);
    const result = await stmt.all<AdminCommentRow>();

    const items: AdminCommentDTO[] = (result.results ?? []).map((r) => ({
      id: r.id,
      entryId: r.entry_id,
      entrySlug: r.entry_slug,
      entryTitle: r.entry_title,
      parentId: r.parent_id,
      authorName: r.user_display_name ?? (r.guest_name || "Guest"),
      authorAvatar: r.user_avatar ?? null,
      authorWebsite: r.guest_website || null,
      guestEmail: r.guest_email,
      isRegisteredUser: Boolean(r.user_id),
      content: r.content,
      status: r.status,
      createdAt: r.created_at,
    }));

    return c.json({ items });
  });

  app.patch(
    "/:id",
    vValidator("json", ModerateCommentSchema, (result, c) => {
      if (!result.success) {
        return validationErrorResponse(c, "comments.invalidModerationPayload", result.issues);
      }
    }),
    async (c) => {
      const id = Number.parseInt(c.req.param("id"), 10);
      if (!Number.isFinite(id)) {
        throw new AppError("BAD_REQUEST", 400, "comments.invalidId");
      }

      const rawDb = c.get("rawDb");
      const input = c.req.valid("json");
      const nowIso = new Date().toISOString();

      const batchResults = await rawDb.batch([
        rawDb
          .prepare("UPDATE comments SET status = ?, updated_at = ? WHERE id = ? RETURNING status")
          .bind(input.status, nowIso, id),
        prepareCacheEpochBumpStatement(rawDb, nowIso),
      ]);

      const updatedRow = (batchResults[0]?.results?.[0] as { status?: CommentStatus } | undefined)
        ?.status;
      if (!updatedRow) {
        throw new AppError("NOT_FOUND", 404, "comments.notFound");
      }

      const cacheEpoch = parseCacheEpochFromBatchResult(
        batchResults[1] as D1Result<{ value_json?: string }> | undefined,
      );
      return c.json({ ok: true, status: updatedRow, cacheEpoch });
    },
  );

  app.delete("/:id", async (c) => {
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) {
      throw new AppError("BAD_REQUEST", 400, "Invalid comment ID");
    }

    const rawDb = c.get("rawDb");
    const nowIso = new Date().toISOString();

    const batchResults = await rawDb.batch([
      rawDb.prepare("UPDATE comments SET parent_id = NULL WHERE parent_id = ?").bind(id),
      rawDb.prepare("DELETE FROM comments WHERE id = ? RETURNING id").bind(id),
      prepareCacheEpochBumpStatement(rawDb, nowIso),
    ]);

    const deletedRow = batchResults[1]?.results?.[0] as { id?: number } | undefined;
    if (!deletedRow) {
      throw new AppError("NOT_FOUND", 404, "Comment not found");
    }

    const cacheEpoch = parseCacheEpochFromBatchResult(
      batchResults[2] as D1Result<{ value_json?: string }> | undefined,
    );
    return c.json({ ok: true, cacheEpoch });
  });

  return app;
}
